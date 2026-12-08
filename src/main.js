import { Viewer } from './viewer.js';
import { lunarProvider } from '../vendor/assetviewer/src/providers/lunar/index.ts';
import { skinName } from '../vendor/assetviewer/src/skin.ts';
import { BoxGeometry, CanvasTexture, DoubleSide, Group, Mesh, MeshStandardMaterial, NearestFilter, RGBAFormat, SRGBColorSpace, UnsignedByteType, Vector2, WebGLRenderTarget } from 'three';

const $ = (id) => document.getElementById(id);
const previewHost = document.querySelector('.preview');
const goButtonMarkup = $('go').innerHTML;
let viewer;
let viewerInitError;
let catalogReady;
let currentModel;
let appearanceItems = [];
let visibleIds = new Set();
let playerRecord;
let renderSequence = 0;
let modelCheckResults = new Map();
let failedModelReasons = new Map();
const officialCapeBitmapCache = new Map();

// Create the WebGL renderer on first use rather than during module evaluation.
// Mobile Safari can refuse an early context allocation while the page is still
// being initialized or restored from the background.
function ensureViewer() {
  if (viewer) return viewer;
  try {
    if (!previewHost) throw new Error('3D preview container not found');
    viewer = new Viewer(previewHost, false);
    viewer.autoRotate = true;
    const canvas = previewHost.querySelector('canvas');
    canvas?.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      $('playerstatus').textContent = 'The WebGL context was lost. Please refresh the page and try again.';
      $('export').disabled = true;
    });
    viewerInitError = undefined;
    return viewer;
  } catch (error) {
    viewerInitError = error;
    console.error('Three.js viewer initialization failed', error);
    throw new Error('3D renderer initialization failed: ' + (error?.message || String(error)));
  }
}

function uuidDash(value) {
  const h = value.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(h)) return value;
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}

function parseAppearance(data) {
  const unique = new Map();
  const containerPattern = /cosmetics|cosmeticIds|cosmetic_ids/i;
  const validId = value => /^[A-Za-z0-9_-]{1,128}$/.test(String(value == null ? '' : value));

  function add(idValue, record = {}) {
    if (!validId(idValue)) return;
    if (record.equipped === false || record.visible === false || record.active === false) return;
    const id = String(idValue);
    const name = record.name || record.displayName || record.display_name ||
      record.cosmeticName || record.cosmetic_name || ('Lunar Cosmetic #' + id);
    const type = record.type || record.cosmeticType || record.cosmetic_type ||
      record.category || record.slot || 'Cosmetic';
    const previous = unique.get(id);
    if (!previous || name !== 'Lunar Cosmetic #' + id) {
      unique.set(id, { id, name: String(name), type: String(type) });
    }
  }

  function walk(value, inCosmetics, seen) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const child of value) {
        if (inCosmetics && (typeof child === 'number' || typeof child === 'string')) add(child);
        else walk(child, inCosmetics, seen);
      }
      return;
    }
    const id = value.id ?? value.cosmeticId ?? value.cosmetic_id;
    if (id != null && (inCosmetics || value.equipped === true || value.name ||
        value.displayName || value.display_name || value.cosmeticType ||
        value.cosmetic_type || value.category)) add(id, value);

    for (const [key, child] of Object.entries(value)) {
      const childIsCosmetics = inCosmetics || containerPattern.test(key);
      if (childIsCosmetics && !containerPattern.test(key) && validId(key) &&
          (child === true || child == null || typeof child === 'object')) {
        add(key, child && typeof child === 'object' ? child : {});
      }
      walk(child, childIsCosmetics, seen);
    }
  }

  walk(data, false, new Set());
  return [...unique.values()];
}

const SLOT_TYPES = [
  ['wings', /wing/i], ['cape', /cape|cloak/i], ['hat', /hat|head|mask|crown|hair|halo|ear/i],
  ['face', /glass|goggle|face|eye|bandanna/i], ['back', /back|bag|quiver|tail/i],
  ['pet', /pet|shoulder|companion/i], ['feet', /shoe|boot|feet|foot/i]
];

function slotIcon(type) {
  const slot = document.createElement('span');
  slot.className = 'slot';
  slot.dataset.slot = SLOT_TYPES.find(([, pattern]) => pattern.test(type))?.[0] ?? 'other';
  slot.setAttribute('aria-hidden', 'true');
  slot.append(Object.assign(document.createElement('i'), { className: 'px' }));
  return slot;
}

function showItems(items, resolvedIds = new Set()) {
  $('count').textContent = items.length + ' cosmetics';
  $('items').replaceChildren();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No equipped Lunar cosmetics were detected.';
    $('items').append(empty);
    return;
  }
  for (const item of items) {
    const card = document.createElement('label');
    card.className = 'cosmetic';
    card.style.cursor = resolvedIds.has(String(item.id)) ? 'pointer' : 'not-allowed';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = visibleIds.has(String(item.id));
    toggle.disabled = !resolvedIds.has(String(item.id));
    toggle.setAttribute('aria-label', 'Show ' + item.name);
    toggle.addEventListener('change', () => {
      if (toggle.checked) visibleIds.add(String(item.id));
      else visibleIds.delete(String(item.id));
      applyVisibleCosmetics().catch(showRenderError);
    });
    const details = document.createElement('span');
    details.style.minWidth = '0';
    const title = document.createElement('b');
    title.textContent = item.name;
    const meta = document.createElement('small');
    meta.textContent = item.type + ' · ID ' + (item.id || '—') +
      (resolvedIds.has(String(item.id)) ? ' · Ready' : failedModelReasons.has(String(item.id)) ? ' · Model failed to load' : lunarProvider.itemById(String(item.id)) ? ' · Not a 3D appearance' : ' · Not in catalog');
    if (failedModelReasons.has(String(item.id))) meta.title = failedModelReasons.get(String(item.id));
    details.append(title, meta);
    card.append(slotIcon(item.type), details, toggle);
    $('items').append(card);
  }
}
function showRenderError(error) {
  console.error(error);
  $('playerstatus').textContent = 'Cosmetic update failed: ' + (error?.message || String(error));
}

async function resolvePlayer(input) {
  const clean = input.trim();
  const compact = clean.replace(/-/g, '');
  const isUuid = /^[0-9a-f]{32}$/i.test(compact);
  if (!isUuid && !/^[A-Za-z0-9_]{1,16}$/.test(clean)) {
    throw new Error('Enter a valid Java username (1–16 letters, numbers, or underscores) or UUID.');
  }
  try {
    const response = await fetch('https://skinrender.dev/api/profile/' + encodeURIComponent(clean));
    if (response.ok) {
      const profile = await response.json();
      if (profile.uuid) return { uuid: uuidDash(profile.uuid), name: profile.name || clean };
    }
  } catch (error) {
    console.warn('Primary profile service unavailable', error);
  }
  if (isUuid) return { uuid: uuidDash(compact), name: clean };
  const response = await fetch('https://api.mojang.com/users/profiles/minecraft/' + encodeURIComponent(clean));
  if (response.status === 404) throw new Error('No premium Java player found: ' + clean + '.');
  if (!response.ok) throw new Error('Player profile service is temporarily unavailable (HTTP ' + response.status + ').');
  const profile = await response.json();
  if (!profile.id) throw new Error('Mojang did not return a player UUID.');
  return { uuid: uuidDash(profile.id), name: profile.name || clean };
}

async function ensureCatalog() {
  catalogReady ??= lunarProvider.load();
  await catalogReady;
}

async function resolveWearables(items) {
  await ensureCatalog();
  const candidates = [...new Set(items.map(item => String(item.id)).filter(Boolean))];
  const catalogItems = candidates
    .map(id => lunarProvider.itemById(id))
    .filter(item => item && item.render === '3d' && item.category !== 'emotes');
  // Probe each model once so CDN/format failures are visible instead of silently disappearing
  // inside the upstream dressPlayer loader.
  await Promise.all(catalogItems.map(async item => {
    const id = String(item.id);
    if (modelCheckResults.has(id)) return;
    const check = (async () => {
      try {
        const test = await lunarProvider.loadModel(item, { raw: true, slim: false });
        test.dispose?.();
        return null;
      } catch (error) {
        return error?.message || String(error);
      }
    })();
    modelCheckResults.set(id, check);
    const reason = await check;
    if (reason) failedModelReasons.set(id, reason);
  }));
  const resolved = catalogItems.filter(item => !failedModelReasons.has(String(item.id)));
  return {
    resolved,
    resolvedIds: new Set(resolved.map(item => String(item.id))),
    failedIds: new Set(failedModelReasons.keys())
  };
}

function setOfficialCapeUvs(box) {
  const toFaceVertices = (x1, y1, x2, y2) => [
    new Vector2(x1 / 64, 1 - y2 / 32),
    new Vector2(x2 / 64, 1 - y2 / 32),
    new Vector2(x2 / 64, 1 - y1 / 32),
    new Vector2(x1 / 64, 1 - y1 / 32)
  ];
  const u = 0, v = 0, width = 10, height = 16, depth = 1;
  const top = toFaceVertices(u + depth, v, u + width + depth, v + depth);
  const bottom = toFaceVertices(u + width + depth, v, u + width * 2 + depth, v + depth);
  const left = toFaceVertices(u, v + depth, u + depth, v + depth + height);
  const front = toFaceVertices(u + depth, v + depth, u + width + depth, v + depth + height);
  const right = toFaceVertices(u + width + depth, v + depth, u + width + depth * 2, v + height + depth);
  const back = toFaceVertices(u + width + depth * 2, v + depth, u + width * 2 + depth * 2, v + height + depth);
  const faces = [
    [right[3], right[2], right[0], right[1]],
    [left[3], left[2], left[0], left[1]],
    [top[3], top[2], top[0], top[1]],
    [bottom[0], bottom[1], bottom[3], bottom[2]],
    [front[3], front[2], front[0], front[1]],
    [back[3], back[2], back[0], back[1]]
  ];
  const values = [];
  for (const face of faces) for (const point of face) values.push(point.x, point.y);
  box.attributes.uv.set(new Float32Array(values));
  box.attributes.uv.needsUpdate = true;
}

async function fetchMojangCapeBitmap(uuid) {
  // Skin Render's profile resolver is CORS-enabled and exposes the original
  // Mojang textures.minecraft.net cape URL/hash without going through Mojang's
  // non-CORS sessionserver endpoint.
  const response = await fetch(
    'https://skinrender.dev/api/profile/' + encodeURIComponent(uuidDash(uuid)),
    { mode: 'cors', headers: { Accept: 'application/json' }, cache: 'no-store' }
  );
  if (!response.ok) throw new Error('Skin Render profile HTTP ' + response.status);
  const profile = await response.json();
  if (!profile.capeHash || !profile.capeUrl) return null;

  let safeCapeUrl;
  try {
    safeCapeUrl = new URL(profile.capeUrl);
  } catch {
    throw new Error('Invalid Mojang official cape URL');
  }
  if (safeCapeUrl.protocol !== 'https:' ||
      safeCapeUrl.hostname !== 'textures.minecraft.net' ||
      !/^\/texture\/[0-9a-f]+$/i.test(safeCapeUrl.pathname) ||
      safeCapeUrl.search || safeCapeUrl.hash) {
    throw new Error('Cape texture is not hosted by Mojang textures.minecraft.net');
  }

  const capeResponse = await fetch(safeCapeUrl.href, { mode: 'cors', cache: 'force-cache' });
  if (!capeResponse.ok) throw new Error('Mojang cape texture HTTP ' + capeResponse.status);
  const bitmap = await createImageBitmap(await capeResponse.blob());
  const validSize = bitmap.width >= 64 && bitmap.height >= 32 &&
    bitmap.width % 32 === 0 && bitmap.height % 32 === 0 &&
    bitmap.width === bitmap.height * 2;
  if (!validSize) {
    bitmap.close?.();
    throw new Error('Mojang cape texture dimensions do not match the expected 64×32 ratio');
  }
  return bitmap;
}

async function fetchFallbackCapeBitmap(uuid) {
  // The documented Skin Render cape image is a flat 10×16 front panel.
  // A player without a cape receives a transparent PNG, so detect that before
  // treating this fallback as an equipped cape.
  const url = 'https://skinrender.dev/render/' + encodeURIComponent(uuidDash(uuid)) + '/cape?size=16';
  const response = await fetch(url, { mode: 'cors', cache: 'no-store' });
  if (!response.ok) throw new Error('Skin Render cape image HTTP ' + response.status);
  const front = await createImageBitmap(await response.blob());
  const frontCanvas = document.createElement('canvas');
  frontCanvas.width = front.width;
  frontCanvas.height = front.height;
  const frontContext = frontCanvas.getContext('2d', { willReadFrequently: true });
  if (!frontContext) {
    front.close?.();
    throw new Error('Could not inspect fallback cape image');
  }
  frontContext.drawImage(front, 0, 0);
  const pixels = frontContext.getImageData(0, 0, front.width, front.height).data;
  let hasVisiblePixel = false;
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 0) { hasVisiblePixel = true; break; }
  }
  if (!hasVisiblePixel) {
    front.close?.();
    return null;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 32;
  const context = canvas.getContext('2d');
  if (!context) {
    front.close?.();
    throw new Error('Could not create standard cape texture canvas');
  }
  context.imageSmoothingEnabled = false;
  // Put the 10×16 panel into both broad faces of the standard cape atlas.
  context.drawImage(front, 0, 0, front.width, front.height, 1, 1, 10, 16);
  context.drawImage(front, 0, 0, front.width, front.height, 12, 1, 10, 16);
  front.close?.();
  return await createImageBitmap(canvas);
}

async function getOfficialCapeBitmap(uuid) {
  const key = uuidDash(uuid);
  if (!officialCapeBitmapCache.has(key)) {
    const pending = (async () => {
      try {
        return await fetchMojangCapeBitmap(key);
      } catch (primaryError) {
        console.warn('Primary Mojang cape lookup failed; trying Skin Render fallback', primaryError);
        return await fetchFallbackCapeBitmap(key);
      }
    })();
    officialCapeBitmapCache.set(key, pending);
    pending.catch(() => officialCapeBitmapCache.delete(key));
  }
  return officialCapeBitmapCache.get(key);
}

async function attachOfficialCape(model, uuid) {
  const bitmap = await getOfficialCapeBitmap(uuid);
  if (!bitmap) return false;
  const canvas = document.createElement('canvas');
  // Normalize all supported Mojang cape atlases to skinview3d's standard 64×32 UV layout.
  canvas.width = 64;
  canvas.height = 32;
  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close?.();
    throw new Error('Could not create official cape texture canvas');
  }
  context.imageSmoothingEnabled = false;
  context.drawImage(bitmap, 0, 0, 64, 32);
  // Keep the cached ImageBitmap alive: this model is rebuilt whenever a cosmetic
  // toggle changes, and subsequent renders reuse the same cached cape bitmap.

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;

  // Reproduce skinview3d's proven 10×16×1 cape box and 64×32 Mojang UV atlas.
  const geometry = new BoxGeometry(1, 1, 1);
  setOfficialCapeUvs(geometry);
  const material = new MeshStandardMaterial({
    map: texture,
    side: DoubleSide,
    transparent: true,
    alphaTest: 1e-5
  });
  const mesh = new Mesh(geometry, material);
  mesh.scale.set(10 / 16, 16 / 16, 1 / 16);
  mesh.position.set(0, -8 / 16, 0.5 / 16);

  const cape = new Group();
  cape.name = 'MojangOfficialCape';
  // AssetViewer's player model is 2 blocks tall (feet at y=0). These offsets
  // translate skinview3d's pixel-space cape placement into block-space.
  cape.position.set(0, 24 / 16, -2 / 16);
  cape.rotation.set((10.8 * Math.PI) / 180, Math.PI, 0);
  cape.add(mesh);

  const playerScene = model.object.children[0];
  if (!playerScene) {
    geometry.dispose();
    material.dispose();
    texture.dispose();
    throw new Error('Player model scene not found; cannot attach the official cape');
  }
  playerScene.add(cape);
  model.officialCape = cape;

  const originalDispose = model.dispose?.bind(model);
  model.dispose = () => {
    playerScene.remove(cape);
    model.officialCape = null;
    geometry.dispose();
    material.dispose();
    texture.dispose();
    originalDispose?.();
  };
  return true;
}

async function applyVisibleCosmetics() {
  if (!playerRecord) return;
  const sequence = ++renderSequence;
  $('playerstatus').textContent = 'Updating visible cosmetics…';
  const { resolved, resolvedIds, failedIds } = await resolveWearables(appearanceItems);
  const selected = resolved.filter(item => visibleIds.has(String(item.id)));
  const model = await lunarProvider.dressPlayer(selected);
  if (sequence !== renderSequence) {
    model.dispose?.();
    return;
  }
  let hasOfficialCape = false;
  let officialCapeError = '';
  try {
    hasOfficialCape = await attachOfficialCape(model, playerRecord.uuid);
  } catch (error) {
    officialCapeError = error?.message || String(error);
    console.warn('Official Mojang cape could not be attached', error);
  }
  if (sequence !== renderSequence) {
    model.dispose?.();
    return;
  }
  viewer.setModel(model);
  currentModel = model;
  $('placeholder').hidden = true;
  $('viewtag').textContent = '3D model loaded';
  $('export').disabled = false;
  $('exportgif').disabled = false;
  $('walking').disabled = false;
  if ($('walking').checked) viewer.setWalking(true);
  const failedNames = appearanceItems.filter(item => failedModelReasons.has(String(item.id))).map(item => item.name || item.id);
  $('playerstatus').textContent =
    (selected.length ? 'Showing ' + selected.length + ' cosmetics' : 'Showing base player skin only') +
    (hasOfficialCape ? ' · Mojang official cape loaded' : officialCapeError ? ' · Official cape load failed: ' + officialCapeError : ' · No Mojang official cape detected') +
    ' · Drag to rotate / scroll to zoom' +
    (failedNames.length ? ' · ' + failedNames.length + ' model(s) failed to load: ' + failedNames.slice(0, 4).join(', ') : '');

}

async function renderOutfit(player, items) {
  ensureViewer();
  await ensureCatalog();
  skinName.value = player.uuid;
  playerRecord = player;
  appearanceItems = items;
  const { resolved, resolvedIds, failedIds } = await resolveWearables(items);
  const catalogItems = new Map(resolved.map(item => [String(item.id), item]));
  const displayItems = items.map(item => {
    const catalogItem = catalogItems.get(String(item.id));
    return catalogItem ? { ...item, name: catalogItem.name, type: catalogItem.category } : item;
  });
  // Keep the catalog names and types, so "Show all" and "Skin and cape only" don't lose them.
  appearanceItems = displayItems;
  visibleIds = new Set(resolved.map(item => String(item.id)));
  showItems(displayItems, resolvedIds);
  $('allOn').disabled = resolved.length === 0;
  $('allOff').disabled = false;
  $('playerstatus').textContent = 'Checking ' + resolved.length + ' available cosmetic models…';
  await applyVisibleCosmetics();
}

$('lookup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('player').value.trim();
  if (!input) return;
  $('go').disabled = true;
  $('go').textContent = 'Searching…';
  $('playerstatus').textContent = 'Looking up player…';
  $('apiStatus').textContent = 'Requesting the Lunar Appearance API…';
  $('placeholder').hidden = false;
  $('placeholder').textContent = 'Loading player data…';
  $('export').disabled = true;
  $('exportgif').disabled = true;
  $('walking').checked = false;
  $('walking').disabled = true;
  if (viewer) viewer.setWalking(false);
  playerRecord = undefined;
  appearanceItems = [];
  visibleIds.clear();
  $('items').replaceChildren();
  $('count').textContent = '…';

  try {
    const player = await resolvePlayer(input);
    $('pname').textContent = player.name;
    $('puuid').textContent = player.uuid;
    $('head').src = 'https://crafatar.com/avatars/' + player.uuid + '?size=64&overlay';
    $('profile').hidden = false;

    $('apiStatus').textContent = 'Player identity resolved. Loading Lunar cosmetics…';
    const response = await fetch(
      'https://api.lunarclientprod.com/v1/user/' + player.uuid + '/appearance',
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) throw new Error('Lunar Appearance API HTTP ' + response.status);
    const appearance = await response.json();
    const items = parseAppearance(appearance);
    $('apiStatus').textContent = 'Loaded ' + items.length + ' cosmetic records. Loading the CDN model catalog…';
    await renderOutfit(player, items);
    $('apiStatus').textContent = 'Lunar appearance data and 3D try-on are ready.';
  } catch (error) {
    console.error(error);
    $('apiStatus').textContent = 'Lookup or rendering failed: ' + error.message;
    $('playerstatus').textContent = 'This preview could not be completed';
    $('placeholder').hidden = false;
    $('placeholder').textContent = 'Load failed: ' + error.message;
    $('export').disabled = true;
    $('exportgif').disabled = true;
    if (!$('items').children.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = error.message;
      $('items').append(empty);
    }
  } finally {
    $('go').disabled = false;
    $('go').innerHTML = goButtonMarkup;
  }
});

$('export').addEventListener('click', () => {
  if (!currentModel || !viewer) return;
  let target;
  try {
    const renderer = viewer.renderer;
    const scene = viewer.scene;
    const camera = viewer.camera;
    const size = renderer.getDrawingBufferSize(new Vector2());
    const width = Math.max(1, Math.floor(size.x));
    const height = Math.max(1, Math.floor(size.y));
    target = new WebGLRenderTarget(width, height, {
      format: RGBAFormat,
      type: UnsignedByteType,
      depthBuffer: true,
      stencilBuffer: false
    });
    const pixels = new Uint8Array(width * height * 4);
    const previousTarget = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    renderer.setRenderTarget(previousTarget);

    // WebGL pixels start at the bottom row; PNG canvas data starts at the top.
    const output = document.createElement('canvas');
    output.width = width;
    output.height = height;
    const context = output.getContext('2d');
    if (!context) throw new Error('Could not create PNG canvas');
    const image = context.createImageData(width, height);
    const stride = width * 4;
    for (let y = 0; y < height; y++) {
      image.data.set(pixels.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
    }
    context.putImageData(image, 0, 0);
    output.toBlob((blob) => {
      if (!blob) {
        $('playerstatus').textContent = 'PNG export failed: the browser returned no image data.';
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'lunar-' + ($('pname').textContent || 'player') + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      $('playerstatus').textContent = 'PNG image generated.';
    }, 'image/png');
  } catch (error) {
    console.error(error);
    $('playerstatus').textContent = 'PNG export failed: ' + error.message;
  } finally {
    target?.dispose();
  }
});

window.addEventListener('beforeunload', () => viewer?.dispose());

$('exportgif').addEventListener('click', async () => {
  if (!currentModel || !viewer) return;
  if (typeof window.GIF !== 'function') {
    $('playerstatus').textContent = 'GIF encoder failed to load. Check your connection and refresh the page.';
    return;
  }
  const button = $('exportgif');
  const oldText = button.textContent;
  const oldRotate = viewer.autoRotate;
  const oldWalking = viewer.walking;
  const walkCaptureStart = performance.now();
  const startRotation = currentModel.object.rotation.y;
  let workerUrl = null;
  button.disabled = true;
  button.textContent = 'Recording…';
  viewer.autoRotate = false;
  // Pause the live walk loop while the export drives deterministic animation frames.
  if (oldWalking) viewer.walking = false;
  $('playerstatus').textContent = oldWalking ? 'Rendering walking GIF (about a 4-second loop)…' : 'Rendering GIF (about a 4-second loop)…';
  try {
    const workerResponse = await fetch('https://cdnjs.cloudflare.com/ajax/libs/gif.js/0.2.0/gif.worker.js');
    if (!workerResponse.ok) throw new Error('GIF worker download failed (HTTP ' + workerResponse.status + ')');
    const workerSource = await workerResponse.text();
    workerUrl = URL.createObjectURL(new Blob([workerSource], { type: 'application/javascript' }));
    const gif = new window.GIF({
      workers: 2,
      quality: 10,
      width: Math.min(480, viewer.renderer.domElement.width),
      height: Math.min(480, viewer.renderer.domElement.height),
      workerScript: workerUrl
    });
    const frames = 36;
    const canvas = viewer.renderer.domElement;
    const ratio = Math.min(1, 480 / Math.max(canvas.width, canvas.height));
    const width = Math.max(1, Math.round(canvas.width * ratio));
    const height = Math.max(1, Math.round(canvas.height * ratio));
    gif.options.width = width;
    gif.options.height = height;
    for (let i = 0; i < frames; i++) {
      currentModel.object.rotation.y = startRotation + (Math.PI * 2 * i / frames);
      if (oldWalking) viewer.updateWalkCycle(walkCaptureStart + i * 100);
      viewer.renderer.render(viewer.scene, viewer.camera);
      gif.addFrame(canvas, { copy: true, delay: 100 });
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    currentModel.object.rotation.y = startRotation;
    viewer.renderer.render(viewer.scene, viewer.camera);
    const blob = await new Promise((resolve, reject) => {
      gif.on('finished', resolve);
      gif.on('error', reject);
      gif.render();
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lunar-' + ($('pname').textContent || 'player') + (oldWalking ? '-walk' : '') + '.gif';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    $('playerstatus').textContent = 'GIF generated and download started.';
  } catch (error) {
    console.error(error);
    $('playerstatus').textContent = 'GIF export failed: ' + (error?.message || String(error));
  } finally {
    if (workerUrl) URL.revokeObjectURL(workerUrl);
    if (currentModel) currentModel.object.rotation.y = startRotation;
    if (oldWalking) viewer.setWalking(true);
    viewer.autoRotate = oldRotate;
    button.disabled = false;
    button.textContent = oldText;
  }
});

$('autorotate').addEventListener('change', (event) => {
  if (viewer) viewer.autoRotate = event.target.checked;
});
$('walking').addEventListener('change', (event) => {
  const enabled = event.target.checked;
  if (!viewer || !currentModel) {
    event.target.checked = false;
    return;
  }
  const boneCount = viewer.walkRig?.bones?.length ?? 0;
  if (enabled && boneCount < 4) {
    event.target.checked = false;
    $('playerstatus').textContent = 'This model has no complete player skeleton, so walking animation is unavailable.';
    return;
  }
  viewer.setWalking(enabled);
  $('playerstatus').textContent = enabled
    ? 'Walk mode enabled · natural gait with front-to-back cape sway'
    : 'Walk mode disabled · standing pose restored';
});
$('allOn').addEventListener('click', () => {
  visibleIds = new Set(appearanceItems.map(item => String(item.id)));
  resolveWearables(appearanceItems).then(({resolvedIds}) => {
    visibleIds = new Set([...visibleIds].filter(id => resolvedIds.has(id)));
    showItems(appearanceItems, resolvedIds);
    return applyVisibleCosmetics();
  }).catch(showRenderError);
});
$('allOff').addEventListener('click', () => {
  resolveWearables(appearanceItems).then(({resolved, resolvedIds}) => {
    // Hide every Lunar cosmetic. The base Minecraft skin and any Mojang account cape remain.
    visibleIds = new Set();
    showItems(appearanceItems, resolvedIds);
    return applyVisibleCosmetics();
  }).catch(showRenderError);
});
