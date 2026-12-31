-- Gibt Menüs und Druckdialog der laufenden App aus (nur für den Build auf macOS).
tell application "System Events" to tell (first process whose name is "velinpdf" or name is "VelinPDF")
	set frontmost to true
	log (get name of every menu bar item of menu bar 1)
	log (get name of every menu item of menu 1 of menu bar item 3 of menu bar 1)
	keystroke "p" using command down
	delay 2
	key code 36
	delay 8
	log (get name of every sheet of window 1)
	log (get name of every button of every sheet of window 1)
	log (get value of every static text of every sheet of window 1)
end tell
