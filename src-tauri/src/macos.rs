//! macOS-Eigenheiten: Menüleiste, Sprache der Systemdialoge und Drucken über PDFKit.
use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSPrintInfo, NSPrintOperation, NSWindow};
use objc2_foundation::{ns_string, NSArray, NSCopying, NSData, NSLocale, NSString, NSUserDefaults};
use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};
use tauri::menu::{Menu, PredefinedMenuItem as P, Submenu};
use tauri::AppHandle;

const LANGUAGES: &str = "AppleLanguages";
/// Merkt, dass `AppleLanguages` von uns stammt und nicht aus den Systemeinstellungen.
const MARKER: &str = "VelinPDFLanguage";

/// Systemdialoge folgen der in VelinPDF gewählten Sprache. macOS liest sie beim
/// Programmstart, deshalb muss das vor dem ersten Fenster passieren.
pub fn apply_language(settings_json: Option<&str>) {
    let chosen = settings_json
        .and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok())
        .and_then(|v| v["language"].as_str().map(str::to_owned))
        .filter(|l| l == "de" || l == "en");
    let defaults = NSUserDefaults::standardUserDefaults();
    let (languages, marker) = (NSString::from_str(LANGUAGES), NSString::from_str(MARKER));
    let ours = defaults.stringForKey(&marker).map(|s| s.to_string());
    if ours == chosen {
        return;
    }
    match chosen {
        Some(l) => {
            let l = NSString::from_str(&l);
            let list = NSArray::from_slice(&[&*l]);
            unsafe {
                defaults.setObject_forKey(Some(&list), &languages);
                defaults.setObject_forKey(Some(&l), &marker);
            }
        }
        None => {
            defaults.removeObjectForKey(&languages);
            defaults.removeObjectForKey(&marker);
        }
    }
}

pub fn system_is_german() -> bool {
    NSLocale::preferredLanguages()
        .firstObject()
        .is_some_and(|l| l.to_string().starts_with("de"))
}

pub fn install_menu(app: &AppHandle, de: bool) -> tauri::Result<()> {
    let l = |g: &'static str, e: &'static str| Some(if de { g } else { e });
    // Bewusst ohne „Fenster schließen“: Cmd+W gehört den Tabs.
    let menu = Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "VelinPDF",
                true,
                &[
                    &P::about(app, l("Über VelinPDF", "About VelinPDF"), None)?,
                    &P::separator(app)?,
                    &P::hide(app, l("VelinPDF ausblenden", "Hide VelinPDF"))?,
                    &P::hide_others(app, l("Andere ausblenden", "Hide Others"))?,
                    &P::show_all(app, l("Alle einblenden", "Show All"))?,
                    &P::separator(app)?,
                    &P::quit(app, l("VelinPDF beenden", "Quit VelinPDF"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                if de { "Bearbeiten" } else { "Edit" },
                true,
                &[
                    &P::cut(app, l("Ausschneiden", "Cut"))?,
                    &P::copy(app, l("Kopieren", "Copy"))?,
                    &P::paste(app, l("Einsetzen", "Paste"))?,
                    &P::select_all(app, l("Alles auswählen", "Select All"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                if de { "Fenster" } else { "Window" },
                true,
                &[&P::minimize(app, l("Im Dock ablegen", "Minimize"))?],
            )?,
        ],
    )?;
    app.set_menu(menu)?;
    Ok(())
}

/// Bereitet den Druck eines PDFs ohne Zusatzränder vor: A4 auf A4 bleibt 100 %.
fn operation(
    data: &[u8],
    fit: bool,
    info: &NSPrintInfo,
    mtm: MainThreadMarker,
) -> Result<Retained<NSPrintOperation>, String> {
    info.setTopMargin(0.0);
    info.setBottomMargin(0.0);
    info.setLeftMargin(0.0);
    info.setRightMargin(0.0);
    info.setHorizontallyCentered(true);
    info.setVerticallyCentered(true);
    let mode = if fit {
        PDFPrintScalingMode::PageScaleToFit
    } else {
        PDFPrintScalingMode::PageScaleNone
    };
    let data = NSData::with_bytes(data);
    unsafe {
        PDFDocument::initWithData(PDFDocument::alloc(), &data)
            .and_then(|d| {
                d.printOperationForPrintInfo_scalingMode_autoRotate(Some(info), mode, true, mtm)
            })
            .ok_or_else(|| "macOS konnte den Druck nicht vorbereiten.".into())
    }
}

/// Öffnet den Druckdialog als Blatt am Fenster.
pub fn print(window: &NSWindow, data: &[u8], title: &str, fit: bool) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("Drucken braucht den Hauptthread")?;
    let info = NSPrintInfo::sharedPrintInfo().copy();
    let op = operation(data, fit, &info, mtm)?;
    op.setJobTitle(Some(&NSString::from_str(title)));
    unsafe {
        op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            window,
            None,
            None,
            std::ptr::null_mut(),
        );
    }
    Ok(())
}

/// Druckt ohne Dialog in eine Datei auf A4; damit prüft der Build die Seitengröße.
pub fn print_to_file(data: &[u8], target: &str, fit: bool) -> Result<(), String> {
    let mtm = MainThreadMarker::new().ok_or("Drucken braucht den Hauptthread")?;
    let info = NSPrintInfo::sharedPrintInfo().copy();
    info.setPaperSize(objc2_foundation::NSSize::new(595.0, 842.0));
    info.setJobDisposition(ns_string!("NSPrintSaveJob"));
    let url = objc2_foundation::NSURL::fileURLWithPath(&NSString::from_str(target));
    unsafe {
        info.dictionary()
            .insert(ns_string!("NSJobSavingURL"), &*url as &objc2::runtime::AnyObject);
    }
    let op = operation(data, fit, &info, mtm)?;
    op.setShowsPrintPanel(false);
    op.setShowsProgressPanel(false);
    if op.runOperation() {
        Ok(())
    } else {
        Err("Druck fehlgeschlagen".into())
    }
}
