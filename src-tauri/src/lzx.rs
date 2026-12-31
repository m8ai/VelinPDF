//! LZX-Dekompression, wie CHM sie verwendet. Jeder Zugriff ist geprüft, weil
//! die Daten aus beliebigen Dateien stammen.

const FRAME: usize = 0x8000;

type Res<T> = Result<T, String>;

fn broken() -> String {
    "Beschädigte CHM-Datei (LZX-Strom)".into()
}

/// 16-Bit-Wörter in Little Endian, darin die Bits von oben nach unten.
struct Bits<'a> {
    data: &'a [u8],
    pos: usize,
    buf: u64,
    left: u32,
}

impl<'a> Bits<'a> {
    fn new(data: &'a [u8]) -> Self {
        Bits { data, pos: 0, buf: 0, left: 0 }
    }
    fn fill(&mut self, n: u32) {
        while self.left < n {
            // Hinter dem Ende folgen gedachte Nullen; `overrun` erkennt Missbrauch.
            let lo = self.data.get(self.pos).copied().unwrap_or(0) as u64;
            let hi = self.data.get(self.pos + 1).copied().unwrap_or(0) as u64;
            self.pos += 2;
            self.buf = (self.buf << 16) | (hi << 8) | lo;
            self.left += 16;
        }
    }
    fn overrun(&self) -> bool {
        self.pos > self.data.len() + 8
    }
    fn peek16(&mut self) -> usize {
        self.fill(16);
        ((self.buf >> (self.left - 16)) & 0xffff) as usize
    }
    fn skip(&mut self, n: u32) {
        self.left -= n;
    }
    /// Bis zu 32 Bit.
    fn read(&mut self, n: u32) -> u32 {
        if n == 0 {
            return 0;
        }
        self.fill(n);
        self.left -= n;
        ((self.buf >> self.left) & ((1u64 << n) - 1)) as u32
    }
    /// Verwirft 1–16 Bit bis zur nächsten Wortgrenze und liefert die Bytestelle.
    fn align(&mut self) -> usize {
        if self.left == 0 {
            self.fill(16);
        }
        let byte = self.pos - (self.left as usize / 16) * 2;
        self.left = 0;
        self.buf = 0;
        self.pos = byte;
        byte
    }
    fn seek(&mut self, pos: usize) {
        self.pos = pos;
        self.left = 0;
        self.buf = 0;
    }
}

/// Kanonischer Huffman-Baum als direkte 16-Bit-Tabelle (Symbol, Länge).
#[derive(Default)]
struct Tree(Vec<(u16, u8)>);

impl Tree {
    fn build(lens: &[u8]) -> Res<Tree> {
        let mut table = vec![(0u16, 0u8); 1 << 16];
        let mut at = 0usize;
        for len in 1..=16u8 {
            for (sym, _) in lens.iter().enumerate().filter(|(_, l)| **l == len) {
                let span = 1usize << (16 - len);
                table
                    .get_mut(at..at + span)
                    .ok_or_else(broken)?
                    .fill((sym as u16, len));
                at += span;
            }
        }
        Ok(Tree(table))
    }
    fn decode(&self, b: &mut Bits) -> Res<usize> {
        let (sym, len) = *self.0.get(b.peek16()).ok_or_else(broken)?;
        if len == 0 || b.overrun() {
            return Err(broken());
        }
        b.skip(len as u32);
        Ok(sym as usize)
    }
}

fn read_lens(b: &mut Bits, lens: &mut [u8]) -> Res<()> {
    let mut pre = [0u8; 20];
    for l in pre.iter_mut() {
        *l = b.read(4) as u8;
    }
    let pre = Tree::build(&pre)?;
    let delta = |old: u8, code: usize| ((old as usize + 17 - code) % 17) as u8;
    let mut i = 0;
    while i < lens.len() {
        let (run, val) = match pre.decode(b)? {
            17 => (b.read(4) as usize + 4, 0),
            18 => (b.read(5) as usize + 20, 0),
            19 => {
                let run = b.read(1) as usize + 4;
                let code = pre.decode(b)?;
                if code > 16 {
                    return Err(broken());
                }
                (run, delta(lens[i], code))
            }
            code => (1, delta(lens[i], code)),
        };
        let end = (i + run).min(lens.len());
        lens[i..end].fill(val);
        i = end;
    }
    Ok(())
}

pub struct Lzx {
    slots: usize,
    base: Vec<usize>,
    extra: Vec<u32>,
    r: [usize; 3],
    main_lens: Vec<u8>,
    len_lens: Vec<u8>,
    main: Tree,
    length: Tree,
    aligned: Tree,
    kind: u32,
    remaining: usize,
    block_size: usize,
    fresh: bool,
    e8_size: i32,
}

impl Lzx {
    pub fn new(window: usize) -> Res<Lzx> {
        let slots = match window {
            0x8000 => 30,
            0x10000 => 32,
            0x20000 => 34,
            0x40000 => 36,
            0x80000 => 38,
            0x100000 => 42,
            0x200000 => 50,
            _ => return Err(broken()),
        };
        let extra: Vec<u32> = (0..slots as u32)
            .map(|i| if i < 4 { 0 } else { (i / 2 - 1).min(17) })
            .collect();
        let base = extra
            .iter()
            .scan(0usize, |acc, e| {
                let b = *acc;
                *acc += 1 << e;
                Some(b)
            })
            .collect();
        let mut lzx = Lzx {
            slots,
            base,
            extra,
            r: [1; 3],
            main_lens: Vec::new(),
            len_lens: Vec::new(),
            main: Tree::default(),
            length: Tree::default(),
            aligned: Tree::default(),
            kind: 0,
            remaining: 0,
            block_size: 0,
            fresh: true,
            e8_size: 0,
        };
        lzx.reset();
        Ok(lzx)
    }

    pub fn reset(&mut self) {
        self.r = [1; 3];
        self.main_lens = vec![0; 256 + 8 * self.slots];
        self.len_lens = vec![0; 249];
        self.remaining = 0;
        self.block_size = 0;
        self.kind = 0;
        self.fresh = true;
    }

    fn block_header(&mut self, b: &mut Bits) -> Res<()> {
        if self.kind == 3 && self.block_size % 2 == 1 {
            let p = b.pos;
            b.seek(p + 1);
        }
        self.kind = b.read(3);
        self.block_size = b.read(24) as usize;
        self.remaining = self.block_size;
        if self.remaining == 0 {
            return Err(broken());
        }
        match self.kind {
            1 | 2 => {
                if self.kind == 2 {
                    let mut l = [0u8; 8];
                    for v in l.iter_mut() {
                        *v = b.read(3) as u8;
                    }
                    self.aligned = Tree::build(&l)?;
                }
                read_lens(b, &mut self.main_lens[..256])?;
                read_lens(b, &mut self.main_lens[256..])?;
                self.main = Tree::build(&self.main_lens)?;
                read_lens(b, &mut self.len_lens)?;
                self.length = Tree::build(&self.len_lens)?;
            }
            3 => {
                let p = b.align();
                for i in 0..3 {
                    let raw = b.data.get(p + i * 4..p + i * 4 + 4).ok_or_else(broken)?;
                    self.r[i] = u32::from_le_bytes(raw.try_into().unwrap()) as usize;
                }
                b.seek(p + 12);
            }
            _ => return Err(broken()),
        }
        Ok(())
    }

    /// Entpackt einen 32-KiB-Rahmen und hängt `want` Bytes an `out` an.
    pub fn frame(&mut self, chunk: &[u8], out: &mut Vec<u8>, want: usize) -> Res<()> {
        let mut b = Bits::new(chunk);
        if self.fresh {
            self.fresh = false;
            self.e8_size = if b.read(1) == 1 { b.read(32) as i32 } else { 0 };
        }
        let start = out.len();
        let end = start + want.min(FRAME);
        while out.len() < end {
            if self.remaining == 0 {
                self.block_header(&mut b)?;
            }
            let before = out.len();
            if self.kind == 3 {
                let n = self.remaining.min(end - out.len());
                let p = b.pos;
                out.extend_from_slice(chunk.get(p..p + n).ok_or_else(broken)?);
                b.seek(p + n);
            } else {
                let sym = self.main.decode(&mut b)?;
                if sym < 256 {
                    out.push(sym as u8);
                } else {
                    let sym = sym - 256;
                    let mut len = sym & 7;
                    if len == 7 {
                        len += self.length.decode(&mut b)?;
                    }
                    len += 2;
                    let slot = sym >> 3;
                    let off = match slot {
                        0 => self.r[0],
                        1 | 2 => {
                            self.r.swap(0, slot);
                            self.r[0]
                        }
                        _ => {
                            let e = self.extra[slot];
                            let low = if self.kind == 2 && e >= 3 {
                                let hi = (b.read(e - 3) as usize) << 3;
                                hi + self.aligned.decode(&mut b)?
                            } else {
                                b.read(e) as usize
                            };
                            let off = self.base[slot] + low - 2;
                            self.r = [off, self.r[0], self.r[1]];
                            off
                        }
                    };
                    if off == 0 || off > out.len() {
                        return Err(broken());
                    }
                    for _ in 0..len {
                        out.push(out[out.len() - off]);
                    }
                }
            }
            let n = out.len() - before;
            self.remaining = self.remaining.checked_sub(n).ok_or_else(broken)?;
        }
        out.truncate(end);
        Ok(())
    }

    pub fn e8_size(&self) -> i32 {
        self.e8_size
    }
}

/// Macht die x86-CALL-Umrechnung rückgängig; `pos` ist die Lage des Rahmens.
pub fn undo_e8(frame: &mut [u8], pos: usize, size: i32) {
    if size == 0 || frame.len() <= 10 || pos >= 0x4000_0000 {
        return;
    }
    let mut i = 0;
    while i < frame.len() - 10 {
        if frame[i] != 0xe8 {
            i += 1;
            continue;
        }
        let cur = (pos + i) as i32;
        let abs = i32::from_le_bytes(frame[i + 1..i + 5].try_into().unwrap());
        if abs >= -cur && abs < size {
            let rel = if abs >= 0 { abs - cur } else { abs.wrapping_add(size) };
            frame[i + 1..i + 5].copy_from_slice(&rel.to_le_bytes());
        }
        i += 5;
    }
}
