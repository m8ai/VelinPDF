//! Liest Microsoft-CHM-Dateien (ITSF/LZX) und verpackt ihren Inhalt als EPUB,
//! das die MuPDF-Engine im Frontend direkt darstellen kann.
//!
//! Die Eingabe ist nicht vertrauenswürdig: Alle Offsets laufen über geprüfte
//! Zugriffe, und die entpackte Größe ist begrenzt.

use std::collections::{HashMap, HashSet};
use std::io::Write;

const MAX_UNPACKED: u64 = 512 * 1024 * 1024;
const FRAME: usize = 0x8000;

type Res<T> = Result<T, String>;

fn bad(what: &str) -> String {
    format!("Beschädigte CHM-Datei ({what})")
}

fn slice(d: &[u8], off: usize, len: usize) -> Res<&[u8]> {
    off.checked_add(len)
        .and_then(|end| d.get(off..end))
        .ok_or_else(|| bad("Dateiende"))
}
fn u32_at(d: &[u8], off: usize) -> Res<u32> {
    Ok(u32::from_le_bytes(slice(d, off, 4)?.try_into().unwrap()))
}
fn u64_at(d: &[u8], off: usize) -> Res<usize> {
    let v = u64::from_le_bytes(slice(d, off, 8)?.try_into().unwrap());
    usize::try_from(v).map_err(|_| bad("Offset"))
}

/// Variabel lange Ganzzahl: 7 Bit pro Byte, höchstwertige zuerst.
fn encint(d: &[u8], pos: &mut usize) -> Res<usize> {
    let mut v: usize = 0;
    for _ in 0..9 {
        let b = *d.get(*pos).ok_or_else(|| bad("Verzeichnis"))?;
        *pos += 1;
        v = v.checked_shl(7).ok_or_else(|| bad("Verzeichnis"))? | (b & 0x7f) as usize;
        if b & 0x80 == 0 {
            return Ok(v);
        }
    }
    Err(bad("Verzeichnis"))
}

struct Entry {
    section: usize,
    offset: usize,
    len: usize,
}

pub struct Chm {
    files: HashMap<String, Entry>,
    names: Vec<String>,
    content0: Vec<u8>,
    content1: Vec<u8>,
    lcid: u32,
}

impl Chm {
    pub fn parse(d: &[u8]) -> Res<Chm> {
        if d.get(0..4) != Some(b"ITSF") {
            return Err(bad("Kennung"));
        }
        let version = u32_at(d, 4)?;
        let lcid = u32_at(d, 0x14)?;
        let dir_off = u64_at(d, 0x48)?;
        let dir_len = u64_at(d, 0x50)?;
        let content_off = if version >= 3 {
            u64_at(d, 0x58)?
        } else {
            dir_off.checked_add(dir_len).ok_or_else(|| bad("Offset"))?
        };
        let dir = slice(d, dir_off, dir_len)?;
        if dir.get(0..4) != Some(b"ITSP") {
            return Err(bad("Verzeichniskopf"));
        }
        let hdr_len = u32_at(dir, 8)? as usize;
        let chunk_size = u32_at(dir, 0x10)? as usize;
        if chunk_size < 0x20 {
            return Err(bad("Blockgröße"));
        }

        let mut files = HashMap::new();
        let mut names = Vec::new();
        for chunk in dir.get(hdr_len..).unwrap_or(&[]).chunks_exact(chunk_size) {
            if &chunk[0..4] != b"PMGL" {
                continue;
            }
            let free = u32_at(chunk, 4)? as usize;
            let end = chunk_size.checked_sub(free).ok_or_else(|| bad("Block"))?;
            let body = &chunk[..end];
            let mut p = 0x14;
            while p < end {
                let n = encint(body, &mut p)?;
                let name = String::from_utf8_lossy(slice(body, p, n)?).into_owned();
                p += n;
                let entry = Entry {
                    section: encint(body, &mut p)?,
                    offset: encint(body, &mut p)?,
                    len: encint(body, &mut p)?,
                };
                names.push(name.clone());
                files.insert(name, entry);
            }
        }

        let mut chm = Chm {
            files,
            names,
            content0: d.get(content_off..).unwrap_or(&[]).to_vec(),
            content1: Vec::new(),
            lcid,
        };
        if chm.files.values().any(|e| e.section == 1) {
            chm.content1 = chm.decompress()?;
        }
        Ok(chm)
    }

    fn read(&self, name: &str) -> Option<&[u8]> {
        let e = self.files.get(name)?;
        let src = match e.section {
            0 => &self.content0,
            1 => &self.content1,
            _ => return None,
        };
        slice(src, e.offset, e.len).ok()
    }

    fn decompress(&self) -> Res<Vec<u8>> {
        const BASE: &str = "::DataSpace/Storage/MSCompressed/";
        let get = |suffix: &str| {
            self.read(&format!("{BASE}{suffix}"))
                .ok_or_else(|| bad("LZX-Daten"))
        };
        let content = get("Content")?;
        let ctl = get("ControlData")?;
        let table = get("Transform/{7FC28940-9D31-11D0-9B27-00A0C91E9C7C}/InstanceData/ResetTable")?;

        if slice(ctl, 4, 4)? != b"LZXC" {
            return Err(bad("LZX-Kopf"));
        }
        // Ab Version 2 zählen Reset-Intervall und Fenster in 32-KiB-Einheiten.
        let unit = if u32_at(ctl, 8)? >= 2 { FRAME } else { 1 };
        let reset_frames = ((u32_at(ctl, 12)? as usize).saturating_mul(unit) / FRAME).max(1);
        let window = (u32_at(ctl, 16)? as usize).saturating_mul(unit);

        let count = u32_at(table, 4)? as usize;
        let table_off = u32_at(table, 12)? as usize;
        let total = u64_at(table, 0x10)?;
        if total as u64 > MAX_UNPACKED || count > total / FRAME + 2 {
            return Err(bad("Größe"));
        }

        let mut out = Vec::with_capacity(total);
        let mut dec = crate::lzx::Lzx::new(window)?;
        let mut e8 = Vec::new();
        for i in 0..count {
            let want = (total - out.len()).min(FRAME);
            if want == 0 {
                break;
            }
            if i > 0 && i % reset_frames == 0 {
                dec.reset();
            }
            let start = u64_at(table, table_off + i * 8)?;
            let last = i + 1 >= count || out.len() + want >= total;
            // Manche Kompressoren (z. B. chmcmd) geben das Ende des letzten
            // Blocks zu knapp an; dort zählt daher der ganze restliche Strom.
            let end = if last {
                content.len()
            } else {
                u64_at(table, table_off + (i + 1) * 8)?.min(content.len())
            };
            let chunk = content.get(start..end).ok_or_else(|| bad("LZX-Tabelle"))?;
            dec.frame(chunk, &mut out, want)?;
            e8.push(dec.e8_size());
        }
        // Erst jetzt umrechnen: Der Decoder braucht die Rohdaten als Verlauf.
        for (i, frame) in out.chunks_mut(FRAME).enumerate() {
            crate::lzx::undo_e8(frame, i * FRAME, e8[i]);
        }
        Ok(out)
    }

    fn fallback_encoding(&self) -> &'static encoding_rs::Encoding {
        use encoding_rs::*;
        match self.lcid & 0x3ff {
            0x01 => WINDOWS_1256,
            0x04 if matches!(self.lcid, 0x0404 | 0x0c04 | 0x1404) => BIG5,
            0x04 => GBK,
            0x05 | 0x0e | 0x15 | 0x18 | 0x1a | 0x1b | 0x24 => WINDOWS_1250,
            0x08 => WINDOWS_1253,
            0x0d => WINDOWS_1255,
            0x11 => SHIFT_JIS,
            0x12 => EUC_KR,
            0x19 | 0x02 | 0x22 | 0x23 => WINDOWS_1251,
            0x1f => WINDOWS_1254,
            _ => WINDOWS_1252,
        }
    }

    fn decode(&self, raw: &[u8]) -> String {
        let head = String::from_utf8_lossy(&raw[..raw.len().min(2048)]).to_ascii_lowercase();
        let declared = head.find("charset=").and_then(|i| {
            let label: String = head[i + 8..]
                .trim_start_matches(['"', '\''])
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            encoding_rs::Encoding::for_label(label.as_bytes())
        });
        let enc = declared.unwrap_or_else(|| {
            if std::str::from_utf8(raw).is_ok() {
                encoding_rs::UTF_8
            } else {
                self.fallback_encoding()
            }
        });
        enc.decode(raw).0.into_owned()
    }
}

#[derive(Debug, Default)]
struct TocNode {
    title: String,
    href: String,
    children: Vec<TocNode>,
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        from = at + name.len();
        if at == 0 || !lower.as_bytes()[at - 1].is_ascii_whitespace() {
            continue;
        }
        let rest = tag[from..].trim_start();
        let Some(rest) = rest.strip_prefix('=') else { continue };
        let rest = rest.trim_start();
        let quote = rest.chars().next()?;
        return Some(if quote == '"' || quote == '\'' {
            rest[1..].split(quote).next()?.to_string()
        } else {
            rest.split(|c: char| c.is_whitespace() || c == '>').next()?.to_string()
        });
    }
    None
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .chars()
        .filter(|c| *c >= ' ' || *c == '\n' || *c == '\t')
        .collect()
}

/// Pfade in CHM beginnen mit „/“ und können ein `ms-its:`-Präfix tragen.
fn clean_path(p: &str) -> String {
    let p = p.rsplit("::").next().unwrap_or(p).replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for s in p.split('/') {
        match s {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

/// Parst die Sitemap (.hhc). Verschachtelte `<UL>` bilden die Hierarchie.
fn parse_hhc(html: &str) -> Vec<TocNode> {
    const MAX_DEPTH: usize = 64;
    let mut stack: Vec<Vec<TocNode>> = vec![Vec::new()];
    let mut cur: Option<TocNode> = None;
    for part in html.split('<').skip(1) {
        let tag = part.split('>').next().unwrap_or("");
        let low = tag.to_ascii_lowercase();
        if low.starts_with("ul") {
            if stack.len() < MAX_DEPTH {
                stack.push(Vec::new());
            }
        } else if low.starts_with("/ul") {
            if stack.len() > 1 {
                let kids = stack.pop().unwrap();
                let top = stack.last_mut().unwrap();
                match top.last_mut() {
                    Some(parent) => parent.children.extend(kids),
                    None => top.extend(kids),
                }
            }
        } else if low.starts_with("object") && low.contains("text/sitemap") {
            cur = Some(TocNode::default());
        } else if low.starts_with("/object") {
            if let Some(n) = cur.take() {
                if !n.title.is_empty() {
                    stack.last_mut().unwrap().push(n);
                }
            }
        } else if low.starts_with("param") {
            if let (Some(n), Some(name), Some(value)) =
                (cur.as_mut(), attr(tag, "name"), attr(tag, "value"))
            {
                match name.to_ascii_lowercase().as_str() {
                    "name" if n.title.is_empty() => n.title = unescape(&value),
                    "local" => n.href = clean_path(&unescape(&value)),
                    _ => {}
                }
            }
        }
    }
    while stack.len() > 1 {
        let kids = stack.pop().unwrap();
        stack.last_mut().unwrap().extend(kids);
    }
    stack.pop().unwrap()
}

/// Nach der Umwandlung in UTF-8 wäre die alte Zeichensatzangabe falsch.
fn drop_charset(s: &str) -> String {
    let head = s.char_indices().nth(2048).map_or(s.len(), |(i, _)| i);
    let Some(at) = s[..head].to_ascii_lowercase().find("charset=") else {
        return s.to_string();
    };
    let start = at + "charset=".len();
    let rest = s[start..].trim_start_matches(['"', '\'']);
    let start = s.len() - rest.len();
    let len = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .unwrap_or(rest.len());
    format!("{}utf-8{}", &s[..start], &rest[len..])
}

fn is_html(name: &str) -> bool {
    let l = name.to_ascii_lowercase();
    l.ends_with(".htm") || l.ends_with(".html") || l.ends_with(".xhtml")
}

fn url_escape(p: &str) -> String {
    let mut out = String::new();
    for b in p.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'.' | b'-' | b'_' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

pub fn to_epub(data: &[u8]) -> Res<Vec<u8>> {
    let chm = Chm::parse(data)?;
    // Einträge mit „::“, „/#…“ und „/$…“ sind interne Verwaltungsdaten.
    let content: Vec<&String> = chm
        .names
        .iter()
        .filter(|n| {
            n.starts_with('/') && !n.ends_with('/') && !n.starts_with("/#") && !n.starts_with("/$")
        })
        .collect();
    let by_lower: HashMap<String, String> = content
        .iter()
        .map(|n| (clean_path(n).to_lowercase(), clean_path(n)))
        .collect();

    let mut toc = content
        .iter()
        .find(|n| n.to_ascii_lowercase().ends_with(".hhc"))
        .and_then(|n| chm.read(n))
        .map(|raw| parse_hhc(&chm.decode(raw)))
        .unwrap_or_default();

    let mut spine: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    fn visit(
        nodes: &mut [TocNode],
        map: &HashMap<String, String>,
        spine: &mut Vec<String>,
        seen: &mut HashSet<String>,
    ) {
        for n in nodes {
            let (path, frag) = match n.href.split_once('#') {
                Some((p, f)) => (p.to_string(), format!("#{f}")),
                None => (n.href.clone(), String::new()),
            };
            match map.get(&path.to_lowercase()) {
                Some(real) => {
                    if is_html(real) && seen.insert(real.clone()) {
                        spine.push(real.clone());
                    }
                    n.href = url_escape(real) + &frag;
                }
                None => n.href.clear(),
            }
            visit(&mut n.children, map, spine, seen);
        }
    }
    visit(&mut toc, &by_lower, &mut spine, &mut seen);
    for n in &content {
        let p = clean_path(n);
        if is_html(&p) && seen.insert(p.clone()) {
            spine.push(p);
        }
    }
    if spine.is_empty() {
        return Err("Diese CHM-Datei enthält keine lesbaren Seiten.".into());
    }

    let title = toc.first().map(|n| n.title.clone()).unwrap_or_default();
    let mut manifest = String::new();
    let mut refs = String::new();
    for (i, p) in spine.iter().enumerate() {
        manifest += &format!(
            "<item id=\"p{i}\" href=\"{}\" media-type=\"application/xhtml+xml\"/>",
            url_escape(p)
        );
        refs += &format!("<itemref idref=\"p{i}\"/>");
    }
    let opf = format!(
        "<?xml version=\"1.0\"?><package xmlns=\"http://www.idpf.org/2007/opf\" version=\"2.0\" unique-identifier=\"id\"><metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{}</dc:title><dc:identifier id=\"id\">chm</dc:identifier></metadata><manifest><item id=\"ncx\" href=\"__toc.ncx\" media-type=\"application/x-dtbncx+xml\"/>{manifest}</manifest><spine toc=\"ncx\">{refs}</spine></package>",
        escape(&title)
    );
    fn ncx(nodes: &[TocNode], first: &str, n: &mut usize) -> String {
        nodes
            .iter()
            .map(|t| {
                *n += 1;
                let id = *n;
                let href = if t.href.is_empty() { first } else { &t.href };
                format!(
                    "<navPoint id=\"n{id}\" playOrder=\"{id}\"><navLabel><text>{}</text></navLabel><content src=\"{}\"/>{}</navPoint>",
                    escape(&t.title),
                    escape(href),
                    ncx(&t.children, href, n)
                )
            })
            .collect()
    }
    let ncx = format!(
        "<?xml version=\"1.0\"?><ncx xmlns=\"http://www.daisy.org/z3986/2005/ncx/\" version=\"2005-1\"><navMap>{}</navMap></ncx>",
        ncx(&toc, &url_escape(&spine[0]), &mut 0)
    );

    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let stored = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored);
    let mut put = |name: &str, bytes: &[u8]| -> Res<()> {
        zip.start_file(name, stored).map_err(|e| e.to_string())?;
        zip.write_all(bytes).map_err(|e| e.to_string())
    };
    put("mimetype", b"application/epub+zip")?;
    put("META-INF/container.xml", b"<?xml version=\"1.0\"?><container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles><rootfile full-path=\"__book.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles></container>")?;
    put("__book.opf", opf.as_bytes())?;
    put("__toc.ncx", ncx.as_bytes())?;
    let mut written = HashSet::new();
    for n in &content {
        let p = clean_path(n);
        if !written.insert(p.to_lowercase()) {
            continue;
        }
        let Some(raw) = chm.read(n) else { continue };
        if is_html(&p) || p.to_ascii_lowercase().ends_with(".css") {
            put(&p, drop_charset(&chm.decode(raw)).as_bytes())?;
        } else {
            put(&p, raw)?;
        }
    }
    drop(put);
    Ok(zip.finish().map_err(|e| e.to_string())?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hhc_hierarchy() {
        let t = parse_hhc(
            r#"<UL><LI><OBJECT type="text/sitemap"><param name="Name" value="A &amp; B"><param name="Local" value="a.htm"></OBJECT>
               <UL><LI><OBJECT type="text/sitemap"><param name="Name" value="Kind"><param name="Local" value="sub\b.htm#x"></OBJECT></UL></UL>"#,
        );
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].title, "A & B");
        assert_eq!(t[0].children[0].href, "sub/b.htm#x");
    }

    #[test]
    fn garbage_never_panics() {
        assert!(Chm::parse(b"ITSF").is_err());
        let mut d = b"ITSF".to_vec();
        d.extend([0xff; 400]);
        assert!(Chm::parse(&d).is_err());
    }

    /// Echte Datei, erzeugt mit Free Pascals `chmcmd` (siehe tests/fixtures).
    #[test]
    fn real_file_roundtrip() {
        let data = include_bytes!("../../tests/fixtures/sample.chm");
        let epub = to_epub(data).unwrap();
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(epub)).unwrap();
        let mut s = String::new();
        std::io::Read::read_to_string(&mut z.by_name("kapitel1.html").unwrap(), &mut s).unwrap();
        assert!(s.contains("Grüße aus Kapitel eins"), "{s}");
        assert!(s.contains("charset=utf-8") && !s.contains("iso-8859-1"), "{s}");
        let c = Chm::parse(data).unwrap();
        let k2 = String::from_utf8(c.read("/kapitel2.html").unwrap().to_vec()).unwrap();
        assert_eq!(k2.len(), 88796);
        assert!(k2.ends_with("<p>Absatz 1499 mit etwas Text, der komprimiert wird. 581</p></body></html>"));
        // Abgeschnittene Dateien müssen Fehler liefern, keine Panik.
        for cut in (0..data.len()).step_by(97) {
            let _ = to_epub(&data[..cut]);
            let mut flipped = data.to_vec();
            flipped[cut] ^= 0x5a;
            let _ = to_epub(&flipped);
        }
    }
}
