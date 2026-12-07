import { Viewer } from '../vendor/assetviewer/src/three/viewer.ts';
import { lunarProvider } from '../vendor/assetviewer/src/providers/lunar/index.ts';
import { skinName } from '../vendor/assetviewer/src/skin.ts';
import { RGBAFormat, UnsignedByteType, Vector2, WebGLRenderTarget } from 'three';

const $ = (id) => document.getElementById(id);
const previewHost = document.querySelector('.preview');
let viewer;
let viewerInitError;
let catalogReady;
let currentModel;

// Create the WebGL renderer on first use rather than during module evaluation.
// Mobile Safari can refuse an early context allocation while the page is still
// being initialized or restored from the background.
function ensureViewer() {
  if (viewer) return viewer;
  try {
    if (!previewHost) throw new Error('找不到 3D 预览容器');
    viewer = new Viewer(previewHost, false);
    viewer.autoRotate = true;
    const canvas = previewHost.querySelector('canvas');
    canvas?.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      $('playerstatus').textContent = 'WebGL 图形上下文已丢失，请刷新页面后重试。';
      $('export').disabled = true;
    });
    viewerInitError = undefined;
    return viewer;
  } catch (error) {
    viewerInitError = error;
    console.error('Three.js viewer initialization failed', error);
    throw new Error('3D 渲染器初始化失败：' + (error?.message || String(error)));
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
      if (childIsCosmetics && validId(key) &&
          (child === true || child == null || typeof child === 'object')) {
        add(key, child && typeof child === 'object' ? child : {});
      }
      walk(child, childIsCosmetics, seen);
    }
  }

  walk(data, false, new Set());
  return [...unique.values()];
}

function showItems(items, resolvedIds = new Set()) {
  $('count').textContent = items.length + ' ITEMS';
  $('items').replaceChildren();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.style.gridColumn = '1/-1';
    empty.textContent = 'API 已返回数据，但暂未识别到饰品条目。';
    $('items').append(empty);
    return;
  }
  for (const item of items) {
    const card = document.createElement('div');
    card.className = 'cosmetic';
    const title = document.createElement('b');
    title.textContent = item.name;
    const meta = document.createElement('small');
    meta.textContent = item.type + ' · ID ' + (item.id || '—') +
      (resolvedIds.has(String(item.id)) ? ' · 已匹配模型' : ' · 未匹配模型');
    card.append(title, meta);
    $('items').append(card);
  }
}

async function resolvePlayer(input) {
  const clean = input.trim();
  const compact = clean.replace(/-/g, '');
  const isUuid = /^[0-9a-f]{32}$/i.test(compact);
  if (!isUuid && !/^[A-Za-z0-9_]{1,16}$/.test(clean)) {
    throw new Error('请输入有效的 Java 玩家名（1-16 位字母、数字、下划线）或 UUID。');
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
  if (response.status === 404) throw new Error('找不到正版 Java 玩家 ' + clean + '。');
  if (!response.ok) throw new Error('玩家资料服务暂时不可用（HTTP ' + response.status + '）。');
  const profile = await response.json();
  if (!profile.id) throw new Error('Mojang 没有返回玩家 UUID。');
  return { uuid: uuidDash(profile.id), name: profile.name || clean };
}

async function ensureCatalog() {
  catalogReady ??= lunarProvider.load();
  await catalogReady;
}

async function renderOutfit(player, items) {
  ensureViewer();
  await ensureCatalog();
  // Use the resolved UUID, not a possibly stale or changed username, for the exact skin.
  skinName.value = player.uuid;

  // The Lunar catalog owns the canonical cosmetic category and render metadata.
  // Do not infer model slots from the Appearance API's generic "type" field.
  const candidates = [...new Set(items.map(item => item.id).filter(Boolean))];
  const resolved = candidates
    .map(id => lunarProvider.itemById(id))
    .filter(item => item && item.render === '3d' && item.category !== 'emotes');
  const resolvedIds = new Set(resolved.map(item => String(item.id)));
  const missing = candidates.filter(id => !resolvedIds.has(String(id))).length;
  const catalogItems = new Map(resolved.map(item => [String(item.id), item]));
  const displayItems = items.map(item => {
    const catalogItem = catalogItems.get(String(item.id));
    return catalogItem ? { ...item, name: catalogItem.name, type: catalogItem.category } : item;
  });
  showItems(displayItems, resolvedIds);

  $('playerstatus').textContent = '正在加载玩家模型与 ' + resolved.length + ' 件真实饰品模型…';
  const model = await lunarProvider.dressPlayer(resolved);
  viewer.setModel(model);
  currentModel = model;
  $('placeholder').hidden = true;
  $('viewtag').textContent = '3D 模型已加载';
  $('export').disabled = false;
  $('playerstatus').textContent =
    '真实 Lunar 3D 模型已加载 · 拖动旋转 / 滚轮缩放' +
    (missing ? ' · ' + missing + ' 条记录未匹配到可穿戴 3D 模型' : '');
}

$('lookup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('player').value.trim();
  if (!input) return;
  $('go').disabled = true;
  $('go').textContent = '查询中…';
  $('playerstatus').textContent = '正在查询玩家…';
  $('apiStatus').textContent = '正在请求 Lunar Appearance API…';
  $('placeholder').hidden = false;
  $('placeholder').textContent = '正在加载玩家数据…';
  $('export').disabled = true;
  $('items').replaceChildren();
  $('count').textContent = '…';

  try {
    const player = await resolvePlayer(input);
    $('pname').textContent = player.name;
    $('puuid').textContent = player.uuid;
    $('head').src = 'https://crafatar.com/avatars/' + player.uuid + '?size=64&overlay';
    $('profile').hidden = false;

    $('apiStatus').textContent = '玩家身份解析成功，正在读取 Lunar 装备…';
    const response = await fetch(
      'https://api.lunarclientprod.com/v1/user/' + player.uuid + '/appearance',
      { headers: { Accept: 'application/json' } }
    );
    if (!response.ok) throw new Error('Lunar Appearance HTTP ' + response.status);
    const appearance = await response.json();
    const items = parseAppearance(appearance);
    $('apiStatus').textContent = '已获取 ' + items.length + ' 条装备记录，正在加载 CDN 模型目录…';
    await renderOutfit(player, items);
    $('apiStatus').textContent = 'Lunar 外观数据与 3D 试穿渲染已完成。';
  } catch (error) {
    console.error(error);
    $('apiStatus').textContent = '查询或渲染失败：' + error.message;
    $('playerstatus').textContent = '本次预览未能完成';
    $('placeholder').hidden = false;
    $('placeholder').textContent = '加载失败：' + error.message;
    $('export').disabled = true;
    if (!$('items').children.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.style.gridColumn = '1/-1';
      empty.textContent = error.message;
      $('items').append(empty);
    }
  } finally {
    $('go').disabled = false;
    $('go').textContent = '查询玩家 ↗';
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
    if (!context) throw new Error('无法创建 PNG 画布');
    const image = context.createImageData(width, height);
    const stride = width * 4;
    for (let y = 0; y < height; y++) {
      image.data.set(pixels.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
    }
    context.putImageData(image, 0, 0);
    output.toBlob((blob) => {
      if (!blob) {
        $('playerstatus').textContent = 'PNG 导出失败：浏览器没有返回图像数据。';
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'lunar-' + ($('pname').textContent || 'player') + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      $('playerstatus').textContent = 'PNG 图片已生成。';
    }, 'image/png');
  } catch (error) {
    console.error(error);
    $('playerstatus').textContent = 'PNG 导出失败：' + error.message;
  } finally {
    target?.dispose();
  }
});

window.addEventListener('beforeunload', () => viewer?.dispose());
