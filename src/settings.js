"use strict";

function initSettings() {
  const dialog = byId("settings-dialog"), startup = byId("settings-startup"), defaults = byId("settings-defaults");
  const errorMessage = byId("settings-error");
  let reading = false, changingStartup = false;

  function showError(error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
  }

  async function refresh() {
    if (!dialog.open || reading || changingStartup) return;
    reading = startup.disabled = true;
    try {
      const settings = await request("getAppSettings");
      startup.checked = settings.startAtSignIn;
      startup.disabled = false;
      byId("settings-default-status").textContent = settings.markdownDefault ?
        "知简笔记是 .md 文件的默认应用。" : "在 Windows 中选择 .md 文件的打开方式。";
    } catch (error) { showError(error); }
    finally { reading = false; }
  }

  byId("settings-open").onclick = () => {
    if (editingLocked) return;
    errorMessage.hidden = true;
    dialog.showModal();
    refresh();
  };
  byId("settings-close").onclick = () => dialog.close();
  window.addEventListener("focus",refresh);

  startup.onchange = async () => {
    const enabled = startup.checked;
    changingStartup = startup.disabled = true;
    errorMessage.hidden = true;
    try { startup.checked = await request("setStartAtSignIn",{enabled}); }
    catch (error) { startup.checked = !enabled; showError(error); }
    finally { changingStartup = startup.disabled = false; }
  };
  defaults.onclick = async () => {
    errorMessage.hidden = true;
    defaults.disabled = true;
    try { await request("openMarkdownDefaults"); }
    catch (error) { showError(error); }
    finally { defaults.disabled = false; }
  };
  byId("choose-library").onclick = () => transition(async () => {
    errorMessage.hidden = true;
    try {
      const next = await request("chooseLibrary");
      if (next) { dialog.close(); await activateLibrary(next); }
    } catch (error) { if (dialog.open) showError(error); else notice(error.message,true); }
  });
  byId("folder").onclick = () => request("folder").catch(showError);
}
