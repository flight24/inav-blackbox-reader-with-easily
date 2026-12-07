"use strict";
const { app, BrowserWindow, shell } = require("electron");
const path = require("path");
let window;
app.setName("INAV Blackbox Reader");
function createWindow() {
    window = new BrowserWindow({
        width: 1440, height: 960, minWidth: 960, minHeight: 640,
        title: "INAV Blackbox Reader", backgroundColor: "#172b36",
        icon: path.join(__dirname, "assets", "app-icon.ico"),
        autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith("https://") || url.startsWith("http://")) shell.openExternal(url);
        else if (url.startsWith("file://")) createWindow();
        return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
        if (!url.startsWith("file://")) {
            event.preventDefault();
            if (/^https?:\/\//.test(url)) shell.openExternal(url);
        }
    });
    window.loadFile(path.join(__dirname, "index.html"));
}
app.whenReady().then(createWindow);
app.on("window-all-closed", () => app.quit());
