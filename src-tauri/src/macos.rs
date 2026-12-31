//! macOS-Eigenheiten: Menüleiste, Sprache der Systemdialoge und Drucken.
use objc2::rc::Retained;
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{NSGraphicsContext, NSPrintInfo, NSPrintOperation, NSView, NSWindow};
use objc2_core_graphics::CGContext;
use objc2_foundation::{
    ns_string, NSArray, NSCopying, NSData, NSLocale, NSPoint, NSRange, NSRect, NSSize, NSString,
    NSUserDefaults,
};
use objc2_pdf_kit::{PDFDisplayBox, PDFDocument};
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

struct Pages {
    doc: Retained<PDFDocument>,
    fit: bool,
}

define_class!(
    /// Zeichnet je Blatt eine PDF-Seite. PDFKits eigener Druck verkleinert auf den
    /// bedruckbaren Bereich und verschiebt dabei; hier bleibt A4 auf A4 bei 100 %.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Pages]
    struct SheetView;

    impl SheetView {
        #[unsafe(method(knowsPageRange:))]
        fn knows_page_range(&self, range: *mut NSRange) -> bool {
            let n = unsafe { self.ivars().doc.pageCount() };
            // Papier kann im Dialog gewechselt haben.
            let paper = paper_size(self.mtm());
            self.setFrameSize(NSSize::new(paper.width, paper.height * n as f64));
            unsafe { *range = NSRange::new(1, n) };
            true
        }

        #[unsafe(method(rectForPage:))]
        fn rect_for_page(&self, page: isize) -> NSRect {
            sheet_rect(page, self.mtm())
        }

        /// Sonst rückt macOS das Blatt um den Druckerrand ein.
        #[unsafe(method(locationOfPrintRect:))]
        fn location_of_print_rect(&self, _rect: NSRect) -> NSPoint {
            NSPoint::new(0.0, 0.0)
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            let (Some(op), Some(gc)) = (NSPrintOperation::currentOperation(self.mtm()), NSGraphicsContext::currentContext()) else {
                return;
            };
            let number = op.currentPage();
            let Some(page) = (unsafe { self.ivars().doc.pageAtIndex((number - 1).max(0) as usize) }) else {
                return;
            };
            let sheet = sheet_rect(number, self.mtm());
            let context = gc.CGContext();
            let cg = Some(&*context);
            unsafe {
                let turned = page.rotation().rem_euclid(180) != 0;
                let size = page.boundsForBox(PDFDisplayBox::CropBox).size;
                let (w, h) = if turned { (size.height, size.width) } else { (size.width, size.height) };
                let sideways = (w > h) != (sheet.size.width > sheet.size.height) && w != h;
                let (fw, fh) = if sideways { (h, w) } else { (w, h) };
                let scale = if self.ivars().fit {
                    (sheet.size.width / fw).min(sheet.size.height / fh)
                } else {
                    1.0
                };
                CGContext::save_g_state(cg);
                CGContext::translate_ctm(
                    cg,
                    sheet.origin.x + sheet.size.width / 2.0,
                    sheet.origin.y + sheet.size.height / 2.0,
                );
                if sideways {
                    CGContext::rotate_ctm(cg, std::f64::consts::FRAC_PI_2);
                }
                CGContext::scale_ctm(cg, scale, scale);
                CGContext::translate_ctm(cg, -w / 2.0, -h / 2.0);
                page.drawWithBox_toContext(PDFDisplayBox::CropBox, &context);
                CGContext::restore_g_state(cg);
            }
        }
    }
);

/// Alle Blätter liegen lückenlos übereinander in einer Ansicht.
fn sheet_rect(page: isize, mtm: MainThreadMarker) -> NSRect {
    let paper = paper_size(mtm);
    NSRect::new(NSPoint::new(0.0, paper.height * (page - 1) as f64), paper)
}

fn paper_size(mtm: MainThreadMarker) -> NSSize {
    NSPrintOperation::currentOperation(mtm)
        .map(|op| op.printInfo())
        .unwrap_or_else(NSPrintInfo::sharedPrintInfo)
        .paperSize()
}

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
    info.setHorizontallyCentered(false);
    info.setVerticallyCentered(false);
    let data = NSData::with_bytes(data);
    let doc = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &data) }
        .ok_or("macOS konnte das PDF nicht lesen.")?;
    let paper = info.paperSize();
    let frame = NSRect::new(
        NSPoint::new(0.0, 0.0),
        NSSize::new(paper.width, paper.height * unsafe { doc.pageCount() } as f64),
    );
    let view = SheetView::alloc(mtm).set_ivars(Pages { doc, fit });
    let view: Retained<SheetView> = unsafe { msg_send![super(view), initWithFrame: frame] };
    Ok(NSPrintOperation::printOperationWithView_printInfo(&view, info))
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
    info.setPaperSize(NSSize::new(595.0, 842.0));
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
