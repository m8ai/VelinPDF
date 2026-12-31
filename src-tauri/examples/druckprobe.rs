//! Druckt ein PDF über denselben Weg wie die Mac-App in eine Datei:
//! druckprobe quelle.pdf ziel.pdf
#[cfg(target_os = "macos")]
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&a[1]).expect("Quelle");
    velinpdf_lib::macos::print_to_file(&data, &a[2], true).expect("Druck");
}
#[cfg(not(target_os = "macos"))]
fn main() {}
