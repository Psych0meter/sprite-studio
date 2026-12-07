// Sprite Studio front end: starts the page once every route is defined.
"use strict";

setTray(S.tray);
loadMe().catch(() => {}).finally(() => { statusLoop.poll(); route(); });
