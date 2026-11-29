/**
 * SWADE Wound Tokens
 *
 * Swaps the token image of player characters (actor type "character") to match
 * their current Wounds. Images are looked up by file name in one folder:
 *
 *   <actor name>_healthy
 *   <actor name>_first_wound
 *   <actor name>_second_wound
 *   <actor name>_third_wound
 *
 * Only the active GM client performs updates, so a change is never applied twice.
 */

const MODULE_ID = "swade-wound-tokens";

/** Index = number of Wounds (0-3), value = file name suffix. */
const WOUND_SUFFIXES = ["healthy", "first_wound", "second_wound", "third_wound"];

/** Supported image extensions. If one name matches several files, earlier entries win. */
const EXTENSIONS = ["webp", "png", "jpg", "jpeg", "avif", "svg", "gif", "apng", "bmp", "tiff", "webm", "mp4", "m4v", "ogv"];

/** How deep to look when "Search subfolders" is on. */
const MAX_FOLDER_DEPTH = 4;

/** A folder listing is reused for this long, so a burst of changes browses the folder only once. */
const INDEX_TTL_MS = 15_000;

/* -------------------------------------------- */
/*  Small helpers                               */
/* -------------------------------------------- */

const isActiveGM = () => game.user.isGM && game.users.activeGM?.id === game.user.id;

const isPlayerCharacter = (actor) => actor?.type === "character";

const decode = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Makes "Aria Vale", "aria_vale" and "Aria-Vale" the same key. */
const normalize = (value) =>
  String(value)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]+/g, "_")
    .replace(/^_+|_+$/g, "");

const pathsMatch = (a, b) => decode(a ?? "") === decode(b ?? "");

/** Wounds clamped to 0-3. Wounds above 3 (Incapacitated) use the third-wound image. */
function woundIndex(actor) {
  const wounds = Math.trunc(Number(actor.system?.wounds?.value ?? 0));
  if (!Number.isFinite(wounds)) return 0;
  return Math.min(Math.max(wounds, 0), WOUND_SUFFIXES.length - 1);
}

function filePicker() {
  return foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
}

/* -------------------------------------------- */
/*  Folder index                                */
/* -------------------------------------------- */

let indexCache = null;

const invalidateIndex = () => {
  indexCache = null;
};

/** Reads the configured folder into a Map of normalized file name -> candidate files. */
async function buildIndex(folder, recursive) {
  const index = new Map();
  const picker = filePicker();

  const visit = async (directory, depth) => {
    let listing;
    try {
      listing = await picker.browse("data", directory);
    } catch (error) {
      console.warn(`${MODULE_ID} | Could not read folder "${directory}"`, error);
      return;
    }

    for (const path of listing.files ?? []) {
      const fileName = decode(path.split("/").pop());
      const dot = fileName.lastIndexOf(".");
      if (dot < 1) continue;
      const rank = EXTENSIONS.indexOf(fileName.slice(dot + 1).toLowerCase());
      if (rank === -1) continue;
      const key = normalize(fileName.slice(0, dot));
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ path, rank });
    }

    if (recursive && depth < MAX_FOLDER_DEPTH) {
      for (const sub of listing.dirs ?? []) await visit(sub, depth + 1);
    }
  };

  await visit(folder, 0);
  for (const candidates of index.values()) candidates.sort((a, b) => a.rank - b.rank);
  return index;
}

/** @returns {Promise<Map|null>} null when no folder is configured */
async function getIndex() {
  const folder = String(game.settings.get(MODULE_ID, "folder") ?? "").trim();
  if (!folder) return null;
  const recursive = game.settings.get(MODULE_ID, "includeSubfolders");
  const key = `${folder}|${recursive}`;
  if (!indexCache || indexCache.key !== key || Date.now() - indexCache.time > INDEX_TTL_MS) {
    indexCache = { key, time: Date.now(), promise: buildIndex(folder, recursive) };
  }
  return indexCache.promise;
}

/* -------------------------------------------- */
/*  Resolving and applying images               */
/* -------------------------------------------- */

const reported = new Set();

/** Reports a missing image once per actor and wound state. */
function reportMissing(name, suffix, loud) {
  const key = `${name}|${suffix}`;
  if (reported.has(key)) return;
  reported.add(key);
  const message = game.i18n.format("SWADEWT.Missing", { name, file: `${name}_${suffix}` });
  if (!loud) return console.debug(`${MODULE_ID} | ${message}`);
  console.warn(message);
  ui.notifications.warn(message);
}

/** Finds the image for a token name, at the current wounds of the given actor. */
function resolveImage(name, actor, index, loud) {
  const suffix = WOUND_SUFFIXES[woundIndex(actor)];
  const match = index.get(normalize(`${name}_${suffix}`))?.[0];
  if (!match) reportMissing(name, suffix, loud);
  return match?.path ?? null;
}

/** Updates the image used when this actor is dragged onto a scene in the future. */
async function syncPrototype(actor, index, loud) {
  const prototype = actor.prototypeToken;
  if (prototype.randomImg) return;
  const path = resolveImage(prototype.name, actor, index, loud);
  if (path && !pathsMatch(prototype.texture?.src, path)) {
    await actor.update({ "prototypeToken.texture.src": path });
  }
}

/** Updates every matching player character token on one scene in a single batch. */
async function syncScene(scene, index, { loud = false, filter = () => true } = {}) {
  const updates = [];
  for (const token of scene.tokens) {
    if (!isPlayerCharacter(token.actor) || !filter(token)) continue;
    const path = resolveImage(token.name, token.actor, index, loud);
    if (path && !pathsMatch(token.texture?.src, path)) updates.push({ _id: token.id, "texture.src": path });
  }
  if (updates.length) await scene.updateEmbeddedDocuments("Token", updates);
}

/** Syncs a single token document (used for unlinked tokens and newly created tokens). */
async function syncTokenDocument(token, { loud = false } = {}) {
  const actor = token?.actor;
  if (!isPlayerCharacter(actor)) return;
  const index = await getIndex();
  if (!index) return;
  const path = resolveImage(token.name, actor, index, loud);
  if (path && !pathsMatch(token.texture?.src, path)) await token.update({ "texture.src": path });
}

/** Syncs one actor: its prototype token and all of its linked tokens on every scene. */
async function syncActor(actor, { loud = false } = {}) {
  if (!isPlayerCharacter(actor)) return;
  if (actor.isToken) return syncTokenDocument(actor.token, { loud });
  const index = await getIndex();
  if (!index) return;
  await syncPrototype(actor, index, loud);
  for (const scene of game.scenes) {
    await syncScene(scene, index, { loud, filter: (token) => token.actorLink && token.actorId === actor.id });
  }
}

/** Syncs every player character, and every player character token on every scene. */
async function syncAll() {
  invalidateIndex();
  const index = await getIndex();
  if (!index) return;
  for (const actor of game.actors) {
    if (isPlayerCharacter(actor)) await syncPrototype(actor, index, false);
  }
  for (const scene of game.scenes) await syncScene(scene, index);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "folder", {
    name: "SWADEWT.Folder.Name",
    hint: "SWADEWT.Folder.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    filePicker: "folder",
    onChange: () => {
      invalidateIndex();
      if (isActiveGM()) syncAll();
    }
  });

  game.settings.register(MODULE_ID, "includeSubfolders", {
    name: "SWADEWT.Subfolders.Name",
    hint: "SWADEWT.Subfolders.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
    onChange: () => {
      invalidateIndex();
      if (isActiveGM()) syncAll();
    }
  });
});

Hooks.once("ready", () => {
  game.modules.get(MODULE_ID).api = { syncAll, syncActor };
  if (!isActiveGM()) return;
  if (!String(game.settings.get(MODULE_ID, "folder") ?? "").trim()) {
    ui.notifications.warn(game.i18n.localize("SWADEWT.FolderNotSet"));
    return;
  }
  // Catches changes made while no GM was connected, and brings existing tokens in line on first use.
  syncAll();
});

// Linked actors: wounds changed, or the prototype token was renamed in its token settings.
Hooks.on("updateActor", (actor, changes) => {
  if (!isActiveGM() || !isPlayerCharacter(actor)) return;
  const woundsChanged = foundry.utils.hasProperty(changes, "system.wounds.value");
  const prototypeRenamed = foundry.utils.hasProperty(changes, "prototypeToken.name");
  if (!woundsChanged && !prototypeRenamed) return;
  syncActor(actor, { loud: true });
});

// Placed tokens: renamed in the token settings, or (unlinked tokens) wounds changed in the delta.
Hooks.on("updateToken", (token, changes) => {
  if (!isActiveGM() || !isPlayerCharacter(token.actor)) return;
  const renamed = "name" in changes;
  const unlinkedWounds = !token.actorLink && foundry.utils.hasProperty(changes, "delta.system.wounds.value");
  if (!renamed && !unlinkedWounds) return;
  syncTokenDocument(token, { loud: true });
});

// Tokens dragged onto a scene should immediately show the right wound state.
Hooks.on("createToken", (token) => {
  if (!isActiveGM() || !isPlayerCharacter(token.actor)) return;
  syncTokenDocument(token, { loud: true });
});
