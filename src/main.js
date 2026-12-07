import { Viewer } from '../vendor/assetviewer/src/three/viewer.ts';
import { lunarProvider } from '../vendor/assetviewer/src/providers/lunar/index.ts';
import { skinName } from '../vendor/assetviewer/src/skin.ts';

const $ = (id) => document.getElementById(id);
const previewHost = document.querySelector('.preview');
let viewer;
let catalogReady;
try {
  viewer = new Viewer(previewHost, false);
  viewer.autoRotate = true;
} catch (error) {
  console.error('Three.js viewer initialization failed', error);
  $('playerstatus').textContent = '3D 渲染器初始化失败：' + error.message;
}

const supportedSlots = new Set([
  'hat','mask','bandanna','glasses','dragon_wings','cloak','pet','companion',
  'suits','backpack','bodywear','shoes','neckwear','auras','belts','shields',
  'wristwear','sword','shovel','hand','items'
]);

function uuidDash(value) {
  const h = value.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(h)) return value;
  return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}

function flatten(value, out = [], seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return out;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const child of value) flatten(child, out, seen);
    return out;
  }
  const keys = Object.keys(value);
  if (keys.some(k => /id/i.test(k)) && keys.some(k => /name|type|cosmetic|item/i.test(k))) out.push(value);
  for (const child of Object.values(value)) flatten(child, out, seen);
  return out;
}

function parseAppearance(data) {
  const unique = new Map();
  for (const item of flatten(data)) {
    const id = item.id ?? item.cosmeticId ?? item.cosmetic_id ?? '';
    const name = item.name ?? item.displayName ?? item.display_name ?? item.type ?? item.cosmeticType ?? 'Lunar Cosmetic';
    if (id !== '' || name !== 'Lunar Cosmetic') {
      unique.set(String(id) + '|' + String(name), {
        id: String(id), name: String(name),
        type: String(item.type ?? item.cosmeticType ?? item.category ?? 'Cosmetic')
      });
    }
  }
  const items = [...unique.values()];
  const slots = new Map();
  for (const item of items) {
    const slot = item.type.toLowerCase();
    if (supportedSlots.has(slot) && item.id) slots.set(slot, item.id);
  }
  return { items, slots };
}

function showItems(items) {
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
    meta.textContent = item.type + ' · ID ' + (item.id || '—');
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

async function renderOutfit(playerName, slots) {
  if (!viewer) throw new Error('3D 渲染器不可用');
  await ensureCatalog();
  skinName.value = playerName;
  const resolved = [...slots.values()]
    .map(id => lunarProvider.itemById(id))
    .filter(Boolean);
  const missing = slots.size - resolved.length;
  $('playerstatus').textContent = '正在加载玩家模型与 ' + resolved.length + ' 件真实饰品模型…';
  const model = await lunarProvider.dressPlayer(resolved);
  viewer.setModel(model);
  $('placeholder').hidden = true;
  $('viewtag').textContent = '3D 模型已加载';
  $('playerstatus').textContent =
    '真实 Lunar 3D 模型已加载 · 拖动旋转 / 滚轮缩放' +
    (missing ? ' · ' + missing + ' 件饰品暂未匹配到 CDN 模型' : '');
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
    const parsed = parseAppearance(appearance);
    showItems(parsed.items);
    $('apiStatus').textContent = '已获取 ' + parsed.items.length + ' 条装备记录，正在加载真实模型…';
    await renderOutfit(player.name, parsed.slots);
    $('apiStatus').textContent = 'Lunar 外观数据已获取，真实 3D 试穿渲染完成。';
  } catch (error) {
    console.error(error);
    $('apiStatus').textContent = '查询或渲染失败：' + error.message;
    $('playerstatus').textContent = '本次预览未能完成';
    $('placeholder').hidden = false;
    $('placeholder').textContent = '加载失败：' + error.message;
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

window.addEventListener('beforeunload', () => viewer?.dispose());
