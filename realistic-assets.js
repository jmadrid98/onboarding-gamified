import * as THREE from './vendor/three/build/three.module.js';
import { GLTFLoader } from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from './vendor/three/examples/jsm/utils/SkeletonUtils.js';

const loader = new GLTFLoader();
const modelCache = new Map();

const POLYFORK_CHAR_BASE = './assets/polyfork';
const POLYFORK_CHAR_FILES = {
  knight: `${POLYFORK_CHAR_BASE}/armoured-knight-hero-07121f.glb`,
  mage: `${POLYFORK_CHAR_BASE}/hooded-cultist-8a488f.glb`,
  barbarian: `${POLYFORK_CHAR_BASE}/dragon-slayer-91ab39.glb`,
  rogue: `${POLYFORK_CHAR_BASE}/forest-ranger-6906b0.glb`,
  guard: `${POLYFORK_CHAR_BASE}/village-guard-5f0f6f.glb`,
  merchant: `${POLYFORK_CHAR_BASE}/merchant-6f606b.glb`,
  tradesman: `${POLYFORK_CHAR_BASE}/tradesman-1707b9.glb`,
  mountaineer: `${POLYFORK_CHAR_BASE}/mountaineer-13df29.glb`
};

const cachedPolyforkChars = new Map();

// ── Orientacion de estaciones y trazo del camino (configurado desde main.js) ──
let STATION_YAW = {};
let ROAD_PTS = [];
export function configureStationLayout(yawMap = {}, roadPoints = []) {
  STATION_YAW = yawMap || {};
  ROAD_PTS = (roadPoints || []).map(p => ({ x: p.x, z: (p.z !== undefined ? p.z : p.y) }));
}
function stationYaw(m) {
  return STATION_YAW[m?.id] || 0;
}
// Convierte un desplazamiento local de la estacion (x a la derecha, -z hacia el fondo) a mundo
function stationLocalToWorld(m, lx, lz) {
  const yaw = stationYaw(m);
  const c = Math.cos(yaw), sn = Math.sin(yaw);
  return { x: m.x + lx * c + lz * sn, z: m.z - lx * sn + lz * c };
}
// Distancia minima de un punto al eje del camino (segmentos)
function distanceToRoad(x, z) {
  let best = Infinity;
  for (let i = 0; i < ROAD_PTS.length - 1; i++) {
    const a = ROAD_PTS[i], b = ROAD_PTS[i + 1];
    if (Math.abs(a.x - x) > 60 || Math.abs(a.z - z) > 60) continue;
    const dx = b.x - a.x, dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    const d = Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
    if (d < best) best = d;
  }
  return best;
}
let characterLoadPromise = null;

export const BRAND_PALETTE = {
  red: 0xcc092f,
  darkRed: 0x900f15,
  silver: 0xe2e8f0,
  white: 0xffffff
};

function loadGltfCharSafe(path) {
  return new Promise(resolve => {
    loader.load(path, resolve, undefined, err => {
      console.warn('Error cargando personaje Polyfork:', path, err);
      resolve(null);
    });
  });
}

export function loadCharacterModel() {
  if (characterLoadPromise) return characterLoadPromise;

  characterLoadPromise = (async () => {
    const entries = await Promise.all(
      Object.entries(POLYFORK_CHAR_FILES).map(async ([key, path]) => [key, await loadGltfCharSafe(path)])
    );
    entries.forEach(([key, gltf]) => {
      if (gltf) cachedPolyforkChars.set(key, gltf);
    });
    return cachedPolyforkChars;
  })();

  return characterLoadPromise;
}

export function loadModel(path) {
  if (!path || typeof path !== 'string') return Promise.resolve(null);
  if (modelCache.has(path)) return modelCache.get(path);
  const p = new Promise(resolve => {
    let resolved = false;
    const safeResolve = val => {
      if (!resolved) {
        resolved = true;
        resolve(val);
      }
    };
    const timer = setTimeout(() => {
      console.warn('Timeout cargando modelo 3D:', path);
      safeResolve(null);
    }, 25000);

    try {
      loader.load(
        path,
        gltf => {
          clearTimeout(timer);
          safeResolve(gltf);
        },
        undefined,
        err => {
          clearTimeout(timer);
          console.warn('Error cargando modelo 3D:', path, err);
          safeResolve(null);
        }
      );
    } catch (e) {
      clearTimeout(timer);
      safeResolve(null);
    }
  });
  modelCache.set(path, p);
  return p;
}

function prepare(root, castShadow = true) {
  root.traverse(o => {
    if (o.isMesh) {
      o.castShadow = castShadow;
      o.receiveShadow = true;
      o.frustumCulled = true;
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        mats.forEach(m => {
          m.roughness = 0.85;
          m.metalness = 0.0;
          m.envMapIntensity = 0.0;
          m.needsUpdate = true;
        });
      }
    }
  });
  return root;
}

// Rock-solid grounded wrapper: guarantees bottom touches y = 0 and is centered in X/Z
async function instantiate(path, targetHeight = 3.0, castShadow = true) {
  if (!path || typeof path !== 'string') return null;
  try {
    const gltf = await loadModel(path);
    if (!gltf || !gltf.scene) return null;

    const wrapper = new THREE.Group();
    let clonedScene = null;
    try {
      clonedScene = cloneSkeleton(gltf.scene);
    } catch {
      clonedScene = gltf.scene.clone(true);
    }
    const clone = prepare(clonedScene, castShadow);
    wrapper.add(clone);

    clone.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(clone);
    const size = box.getSize(new THREE.Vector3());
    const scale = targetHeight / Math.max(0.001, size.y);
    clone.scale.setScalar(scale);

    clone.updateMatrixWorld(true);
    const boxScaled = new THREE.Box3().setFromObject(clone);
    const isTree = typeof path === 'string' && path.toLowerCase().includes('tree');
    // Sink trees 22cm deeper into the slope so the flat trunk cut never hovers in the air!
    const sinkOffset = isTree ? (targetHeight * 0.05 + 0.14) : 0.03;
    clone.position.y = -boxScaled.min.y - sinkOffset;
    clone.position.x = -((boxScaled.min.x + boxScaled.max.x) / 2);
    clone.position.z = -((boxScaled.min.z + boxScaled.max.z) / 2);

    // Natural Root Grounding: soft ambient contact shadow disk under the trunk
    if (isTree) {
      const shadowRadius = Math.max(0.7, targetHeight * 0.18);
      const shadowGeo = new THREE.CircleGeometry(shadowRadius, 14);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowMat = new THREE.MeshBasicMaterial({
        color: 0x142010,
        transparent: true,
        opacity: 0.40,
        depthWrite: false
      });
      const shadowDisk = new THREE.Mesh(shadowGeo, shadowMat);
      shadowDisk.position.y = 0.03;
      wrapper.add(shadowDisk);
    }

    wrapper.userData.animations = gltf.animations || [];
    return wrapper;
  } catch (e) {
    return null;
  }
}

function seeded(i) {
  const x = Math.sin(i * 999.91) * 43758.5453;
  return x - Math.floor(x);
}

// ── Model Paths Catalog ──────────────────────────────────────────────────────
const ASSETS = {
  trees: [
    './assets/stylized/nature/Tree_1_A_Color1.gltf',     // 0: Roble frondoso grande estilizado (copa redondeada verde vivo)
    './assets/stylized/nature/Tree_1_B_Color1.gltf',     // 1: Roble frondoso mediano estilizado
    './assets/stylized/nature/Tree_1_C_Color1.gltf',     // 2: Roble frondoso extendido estilizado
    './assets/stylized/nature/Tree_2_A_Color1.gltf',     // 3: Pino/conífera estilizada verde vivo A
    './assets/stylized/nature/Tree_2_B_Color1.gltf',     // 4: Pino/conífera estilizada verde vivo B
    './assets/stylized/nature/Tree_2_C_Color1.gltf',     // 5: Pino/conífera estilizada verde vivo C
    './assets/stylized/nature/Tree_3_A_Color1.gltf',     // 6: Árbol cónico alto estilizado verde A (ciprés/álamo)
    './assets/stylized/nature/Tree_3_B_Color1.gltf',     // 7: Árbol cónico estilizado verde B
    './assets/stylized/nature/Tree_3_C_Color1.gltf',     // 8: Árbol cónico estilizado verde C
    './assets/stylized/nature/Tree_4_A_Color1.gltf',     // 9: Árbol sabana/paraguas de copa ancha verde
    './assets/stylized/nature/Tree_5_A_Color1.gltf',     // 10: Árbol verde vivo frondoso estilizado
    './assets/stylized/nature/Tree_6_A_Color1.gltf',     // 11: Sauce llorón / árbol verde esbelto estilizado
    './assets/stylized/nature/Tree_7_A_Color1.gltf',     // 12: Árbol majestuoso colosal verde denso estilizado
    './assets/polyfork/birch-tree-181b33.glb',          // 13: Abedul con tronco blanco y hojas verdes vivas
    './assets/polyfork/tall-pine-tree-ab4108.glb',       // 14: Pino verde alto natural
    './assets/polyfork/broadleaf-oak-997c22.glb',        // 15: Roble natural de copa frondosa verde
    './assets/polyfork/maple-tree-65fa12.glb',           // 16: Arce verde frondoso
    './assets/polyfork/young-pine-0d7695.glb'            // 17: Pino silvestre joven verde
  ],
  bushes: [
    './assets/polyfork/round-bush-cd2ac0.glb',          // 0: Arbusto globular verde vivo frondoso natural
    './assets/polyfork/bush-8bb596.glb',                // 1: Arbusto silvestre verde denso con ramas
    './assets/polyfork/fern-plant-1559b8.glb',           // 2: Helecho silvestre verde vivo 3D
    './assets/polyfork/grass-tuft-a40a08.glb',          // 3: Mechón de hierba natural verde 3D
    './assets/polyfork/wildflower-68d3a1.glb',          // 4: Flores silvestres campestres 3D
    './assets/polyfork/azalea-bush-7bb14d.glb',         // 5: Arbusto en flor azalea 3D
    './assets/polyfork/berry-bush-ee4812.glb'           // 6: Arbusto silvestre con bayas rojas 3D
  ],
  rocks: [
    './assets/stylized/nature/Rock_1_A_Color1.gltf',     // 0: Peñasco de roca estilizada A
    './assets/stylized/nature/Rock_1_E_Color1.gltf',     // 1: Roca redondeada estilizada
    './assets/stylized/nature/Rock_2_A_Color1.gltf',     // 2: Roca mediana estilizada
    './assets/stylized/nature/Rock_3_A_Color1.gltf',     // 3: Roca estilizada baja
    './assets/stylized/nature/Rock_5_A_Color1.gltf'      // 4: Piedra grande estilizada
  ],
  props: {
    chest: './assets/stylized/props/chest_gold.gltf',
    stackedBoxes: './assets/stylized/props/box_stacked.gltf',
    largeBox: './assets/stylized/props/box_large.gltf',
    barrel: './assets/stylized/props/barrel_large.gltf',
    signingTable: './assets/stylized/props/table_long_tablecloth_decorated_A.gltf',
    banner: './assets/stylized/props/banner_shield_blue.gltf'
  },
  polyfork: {
    // Modelos medievales de estaciones (Polyfork, verificados visualmente)
    saddleRack: './assets/polyfork/saddle-on-a-rack-f034cd.glb',
    adventurerBackpack: './assets/polyfork/adventurer-s-backpack-b1365c.glb',
    saddledHorse: './assets/polyfork/saddled-horse-da86d3.glb',
    kiteShield: './assets/polyfork/kite-shield-343e62.glb',
    heaterShield: './assets/polyfork/heater-shield-c51b76.glb',
    towerShield: './assets/polyfork/tower-shield-09ff7d.glb',
    tateShield: './assets/polyfork/tate-standing-shield-e5513e.glb',
    timberCrate: './assets/polyfork/timber-crate-ba0739.glb',
    hangingSignboard: './assets/polyfork/hanging-signboard-c10e01.glb',
    gabledFarmhouse: './assets/polyfork/gabled-farmhouse-c7534f.glb',
    timberTrestleTable: './assets/polyfork/timber-trestle-table-024d88.glb',
    spellScroll: './assets/polyfork/spell-scroll-29d32d.glb',
    tableCandleLantern: './assets/polyfork/table-candle-lantern-a7b5af.glb',
    cirioStand: './assets/polyfork/cirio-stand-828e85.glb',
    churchPew: './assets/polyfork/church-pew-dae6d7.glb',
    campaignMapScroll: './assets/polyfork/campaign-map-scroll-d4a382.glb',
    drapedBanquetTable: './assets/polyfork/draped-banquet-table-0f0b81.glb',
    commanderStool: './assets/polyfork/commander-s-camp-stool-d7fa4c.glb',
    soldiersTent: './assets/polyfork/soldiers-tent-4bd5b9.glb',
    torchStake: './assets/polyfork/torch-stake-d82a2c.glb',
    villageHall: './assets/polyfork/village-hall-c6d3c8.glb',
    factionBanner: './assets/polyfork/faction-banner-pole-39835b.glb',
    palisadeWall: './assets/polyfork/palisade-wall-621e29.glb',
    teokeBucket: './assets/polyfork/wooden-teoke-bucket-e65f35.glb',
    spearRack: './assets/polyfork/weapon-rack-eb5fe6.glb',
    farmDog: './assets/polyfork/farm-dog-723730.glb',
    roofedWell: './assets/polyfork/roofed-well-43a2fc.glb',
    hearthLogBench: './assets/polyfork/hearth-log-bench-c3c5ec.glb',
    hammock: './assets/polyfork/hammock-on-posts-7d5c47.glb',
    woolRug: './assets/polyfork/wool-rug-ab2bd1.glb',
    sheep: './assets/polyfork/sheep-base.glb',
    cauldronOnCoals: './assets/polyfork/cauldron-on-coals-ddbab6.glb',
    cheeseWedge: './assets/polyfork/cheese-wedge-a5c99b.glb',
    chickenCoop: './assets/polyfork/chicken-coop-371f97.glb',
    villageChicken: './assets/polyfork/village-chicken-9ba715.glb',
    hempGrainSack: './assets/polyfork/hemp-grain-sack-f91edc.glb',
    overflowingChest: './assets/polyfork/overflowing-treasure-chest-3d6ee0.glb',
    coinHoard: './assets/polyfork/coin-hoard-heap-07b6e4.glb',
    goldCoinStack: './assets/polyfork/gold-coin-stack-a9ef52.glb',
    coinPouch: './assets/polyfork/coin-pouch-be4dd8.glb',
    jewelCasket: './assets/polyfork/jewel-casket-975ecc.glb',
    bullionBundle: './assets/polyfork/strapped-bullion-bundle-26de2d.glb',
    villagerNpc: './assets/polyfork/villager-40255c.glb',
    signalBeaconTower: './assets/polyfork/signal-beacon-tower-9c0d1a.glb',
    handBell: './assets/polyfork/hand-bell-cc0a37.glb',
    oakBarrel: './assets/polyfork/oak-barrel-b65311.glb',
    pigeon: './assets/polyfork/pigeon-base.glb',
    packMule: './assets/polyfork/pack-mule-base.glb',
    stoneFarmhouse: './assets/polyfork/stone-farmhouse-billet-2dbbf2.glb',
    alcoveBookcase: './assets/polyfork/alcove-bookcase-83894d.glb',
    spellbook: './assets/polyfork/spellbook-1e8dfe.glb',
    archiveChest: './assets/polyfork/treasure-chest-c2ac4f.glb',
    clayStoragePot: './assets/polyfork/clay-storage-pot-626452.glb',
    campaignJournal: './assets/polyfork/campaign-journal-18037d.glb',
    wovenBasket: './assets/polyfork/woven-storage-basket-983d80.glb',
    farmLantern: './assets/polyfork/farm-lantern-747dc8.glb',
    plankBench: './assets/polyfork/plank-bench-c46528.glb',
    flameBrazier: './assets/polyfork/flame-brazier-bbf74a.glb',
    woodenBarrelTall: './assets/polyfork/wooden-barrel-6afab0.glb',
    countryWell: './assets/polyfork/country-well-8feec8.glb',
    grapes: './assets/polyfork/grapes-e7ddb2.glb',
    goat: './assets/polyfork/goat-base.glb',
    milkChurnStand: './assets/polyfork/milk-churn-stand-130fe2.glb',
    blacksmithShop: './assets/polyfork/blacksmith-s-shop-9c5f43.glb',
    leatherBellows: './assets/polyfork/leather-forge-bellows-7f6d42.glb',
    archeryTarget: './assets/polyfork/archery-target-762034.glb',
    plankTrough: './assets/polyfork/plank-trough-baf3d5.glb',
    farmerNpc: './assets/polyfork/farmer-304a43.glb',
    greatHelm: './assets/polyfork/great-helm-2551bc.glb',
    rulersThrone: './assets/polyfork/ruler-s-throne-on-b44928.glb',
    carvedEffigy: './assets/polyfork/carved-knight-effigy-900a64.glb',
    logCabin: './assets/polyfork/log-cabin-4fac3b.glb',
    graniteBlock: './assets/polyfork/granite-plaza-block-712f1b.glb',
    horsePlough: './assets/polyfork/horse-plough-85a82e.glb',
    sawhorse: './assets/polyfork/firewood-processing-stand-b186ea.glb',
    draftHorse: './assets/polyfork/draft-horse-519160.glb',
    saddleQuern: './assets/polyfork/saddle-quern-food-mill-8e3657.glb',
    choppingBlock: './assets/polyfork/chopping-block-073b5e.glb',
    artEasel: './assets/polyfork/art-easel-078422.glb',
    crown: './assets/polyfork/crown-a294ce.glb',
    tupaTower: './assets/polyfork/tupa-stone-tower-801c13.glb',
    portcullis: './assets/polyfork/barred-portcullis-2aa444.glb',
    churchNaveWall: './assets/polyfork/church-nave-wall-a6f070.glb',
    chestDais: './assets/polyfork/chest-dais-d2bc39.glb',
    bardedHorse: './assets/polyfork/barded-war-horse-6e921e.glb',
    wallTorch: './assets/polyfork/wall-torch-bracket-f5ad14.glb',
    twoStoryHouse: './assets/polyfork/two-story-house-40f6dc.glb',
    windmill: './assets/polyfork/windmill-3aad49.glb',
    waterMill: './assets/polyfork/water-mill-b31972.glb',
    stiltedGranary: './assets/polyfork/stilted-granary-3e7d7d.glb',
    legendaryChest: './assets/polyfork/legendary-chest-4abed4.glb',
    spilledCoinPile: './assets/polyfork/spilled-coin-pile-caccf6.glb',
    goldIngot: './assets/polyfork/gold-ingot-8da28a.glb',
    haystack: './assets/polyfork/haystack-77b0dd.glb',
    wheelbarrow: './assets/polyfork/wheelbarrow-13f422.glb',
    waterTrough: './assets/polyfork/water-trough-318ee1.glb',
    // Estructuras y edificios base
    villageTavern: './assets/polyfork/village-tavern-4e94e3.glb',
    villageWell: './assets/polyfork/village-well-f8e361.glb',
    timberTable: './assets/polyfork/heavy-timber-picnic-table-1ac060.glb',
    campNoticeBoard: './assets/polyfork/camp-notice-board-c0be42.glb',
    fourWheelWagon: './assets/polyfork/four-wheel-wagon-adb946.glb',
    woodenCrate: './assets/polyfork/wooden-crate-b9c96a.glb',
    woodenFence: './assets/polyfork/wooden-fence-3d8ee7.glb',
    lampPost: './assets/polyfork/lamp-post-c9e409.glb',
    grainSack: './assets/polyfork/grain-sack-401d96.glb',
    canvasWallTent: './assets/polyfork/canvas-wall-tent-de8a04.glb',
    canvasRidgeTent: './assets/polyfork/canvas-ridge-tent-f0df0d.glb',
    watchtower: './assets/polyfork/watchtower-140f78.glb',
    blacksmithForge: './assets/polyfork/blacksmith-forge-09fa85.glb',
    anvil: './assets/polyfork/anvil-1286cb.glb',
    quenchBarrel: './assets/polyfork/quench-barrel-0c78fd.glb',
    weaponRack: './assets/polyfork/weapon-rack-082d7f.glb',
    armourStand: './assets/polyfork/armour-stand-3d77c4.glb',
    woodenCart: './assets/polyfork/wooden-cart-bf83d8.glb',
    campfireCookTripod: './assets/polyfork/campfire-cook-tripod-d95a1e.glb',
    stoneCampfire: './assets/polyfork/stone-ring-campfire-8a0c6f.glb',
    firewoodStack: './assets/polyfork/firewood-stack-8a2899.glb',
    stoneChapel: './assets/polyfork/stone-chapel-03e774.glb',
    stoneAltar: './assets/polyfork/stone-altar-8f3a0a.glb',
    lowStoneWall: './assets/polyfork/low-stone-wall-8a8ea3.glb',
    chainedBookLectern: './assets/polyfork/chained-book-lectern-381597.glb',
    scrollRack: './assets/polyfork/scroll-rack-f465dd.glb',
    standingKnightStatue: './assets/polyfork/standing-knight-statue-8bdcc9.glb',
    ironStrongbox: './assets/polyfork/iron-banded-strongbox-698383.glb',
    standingBrazier: './assets/polyfork/standing-brazier-c9e4ee.glb',
    candleSpikeCluster: './assets/polyfork/candle-spike-cluster-d7c566.glb',
    timberBarn: './assets/polyfork/timber-barn-90b3ce.glb',
    thatchedCottage: './assets/polyfork/thatched-cottage-0e63f5.glb',
    splitLogBench: './assets/polyfork/split-log-bench-289780.glb',
    clayBreadOven: './assets/polyfork/clay-bread-oven-860b06.glb',
    marketStall: './assets/polyfork/market-stall-94937d.glb',
    basketOfProduce: './assets/polyfork/basket-of-produce-7420cf.glb',
    polyforkBarrel: './assets/polyfork/barrel-aadc94.glb',
    flowerPlanter: './assets/polyfork/flower-planter-500ed2.glb',
    breadLoaf: './assets/polyfork/bread-loaf-0e0ab5.glb',
    rusticPie: './assets/polyfork/pie-c27178.glb',
    goblet: './assets/polyfork/goblet-87c3ba.glb',
    wineJug: './assets/polyfork/clay-wine-jug-b4ebd3.glb',
    roastMeat: './assets/polyfork/charred-meat-haunch-be1ea2.glb',
    cazuelaPot: './assets/polyfork/cazuela-pot-79f0ee.glb',
    villageGatehouse: './assets/polyfork/village-gatehouse-181a9e.glb',
    flowerBed: './assets/polyfork/flower-bed-708e73.glb',
    woodenGate: './assets/polyfork/wooden-gate-0e001c.glb',
    woodenBridge: './assets/polyfork/wooden-bridge-9d2308.glb',
    archedFootBridge: './assets/polyfork/arched-foot-bridge-0da34f.glb',
    creekFootbridge: './assets/polyfork/creek-footbridge-d35cf7.glb',
    logPlankBridge: './assets/polyfork/log-plank-bridge-a5f74f.glb',
    signpost: './assets/polyfork/signpost-8287c3.glb',
    trailSignpost: './assets/polyfork/trail-signpost-bd29a7.glb',
    azaleaBush: './assets/polyfork/azalea-bush-7bb14d.glb',
    berryBush: './assets/polyfork/berry-bush-ee4812.glb',
    roundBush: './assets/polyfork/round-bush-cd2ac0.glb',
    wildflower: './assets/polyfork/wildflower-68d3a1.glb',
    cobbledYardTile: './assets/polyfork/cobbled-yard-tile-d00544.glb',
    flagstoneFloorTile: './assets/polyfork/flagstone-floor-tile-2a04ea.glb',

    // Modelos tematicos exclusivos descargados de Polyfork para las 17 estaciones (CERO repeticion)
    laptop: './assets/polyfork/laptop-e775ba.glb',
    lanyardBadge: './assets/polyfork/lanyard-and-badge-941f5a.glb',
    accessSpeedgate: './assets/polyfork/access-control-speedgate-19705e.glb',
    issueDesk: './assets/polyfork/issue-desk-with-gate-3ee2a9.glb',
    vitalSignsMonitor: './assets/polyfork/vital-signs-monitor-632560.glb',
    vaultStrongroom: './assets/polyfork/vault-strongroom-d2c032.glb',
    waitingRoomChair: './assets/polyfork/waiting-room-chair-5e20cc.glb',
    welcomeWeekTentStall: './assets/polyfork/welcome-week-tent-stall-c27020.glb',
    orchestraChair: './assets/polyfork/orchestra-chair-9538ec.glb',
    foundersStatue: './assets/polyfork/founder-s-statue-71c269.glb',
    campusBannerPole: './assets/polyfork/campus-banner-pole-5fdf90.glb',
    viewCube: './assets/polyfork/view-cube-1f8553.glb',
    fireExtinguisher: './assets/polyfork/fire-extinguisher-95dca1.glb',
    wheeledFireExtinguisher: './assets/polyfork/wheeled-fire-extinguisher-4bde8b.glb',
    wetFloorSign: './assets/polyfork/wet-floor-sign-d39967.glb',
    firePointStation: './assets/polyfork/fire-point-station-dfd230.glb',
    officeCoffeeMachine: './assets/polyfork/office-coffee-machine-9da5e6.glb',
    takeawayCoffeeCup: './assets/polyfork/takeaway-coffee-cup-1fd6dd.glb',
    loungeSofa: './assets/polyfork/lounge-sofa-c34b3e.glb',
    wireShelvingRack: './assets/polyfork/wire-shelving-rack-799aec.glb',
    cafeParasol: './assets/polyfork/cafe-parasol-61a313.glb',
    smartphone: './assets/polyfork/smartphone-5f05e5.glb',
    servingTray: './assets/polyfork/serving-tray-a1cf27.glb',
    waterCarafe: './assets/polyfork/water-carafe-6f1774.glb',
    wasteSortingStation: './assets/polyfork/waste-sorting-station-adeefd.glb',
    atmTerminal: './assets/polyfork/atm-terminal-3b84f5.glb',
    ticketRedemptionKiosk: './assets/polyfork/ticket-redemption-kiosk-052608.glb',
    bandedCashBundle: './assets/polyfork/banded-cash-bundle-7da278.glb',
    bigWrappedPresent: './assets/polyfork/big-wrapped-present-57b639.glb',
    wrappedPresentPile: './assets/polyfork/wrapped-present-pile-b2ddd9.glb',
    vintageMicrophoneStand: './assets/polyfork/vintage-microphone-stand-c5ba82.glb',
    callHeadset: './assets/polyfork/call-headset-a95887.glb',
    conferenceCameraBar: './assets/polyfork/conference-camera-bar-419e10.glb',
    whiteboard: './assets/polyfork/whiteboard-ea98f7.glb',
    computerBenchRunLit: './assets/polyfork/computer-bench-run-lit-87d9cf.glb',
    lecturerPodium: './assets/polyfork/lecturer-s-podium-e77fe6.glb',
    professor: './assets/polyfork/professor-14dc4d.glb',
    filingCabinet: './assets/polyfork/filing-cabinet-f8a251.glb',
    writeUpDesk: './assets/polyfork/write-up-desk-38763a.glb',
    breakoutSofaModule: './assets/polyfork/breakout-sofa-module-1bb15e.glb',
    benchDeskModule: './assets/polyfork/bench-desk-module-23c16f.glb',
    meetingRoomDisplay: './assets/polyfork/meeting-room-display-fddfc3.glb',
    heavyTimberPicnicTable: './assets/polyfork/heavy-timber-picnic-table-1ac060.glb',
    charredMeatHaunch: './assets/polyfork/charred-meat-haunch-be1ea2.glb',
    pie: './assets/polyfork/pie-c27178.glb',
    clayWineJug: './assets/polyfork/clay-wine-jug-b4ebd3.glb',
    goblet: './assets/polyfork/goblet-87c3ba.glb',
    trophyPlinth: './assets/polyfork/natural-20-trophy-plinth-c31c9c.glb',
    handCursor: './assets/polyfork/hand-cursor-62192f.glb',
    goldBalanceScale: './assets/polyfork/gold-balance-scale-66497b.glb',
    bookshelf: './assets/polyfork/bookshelf-5e881a.glb',
    colonnadeRun: './assets/polyfork/colonnade-run-d765e3.glb',
    facultyOfficeDesk: './assets/polyfork/faculty-office-desk-a6575a.glb',
    paintedTavernaChair: './assets/polyfork/painted-taverna-chair-f4e97e.glb',
    graduateInGown: './assets/polyfork/graduate-in-gown-c72050.glb',
    trophyCabinet: './assets/polyfork/trophy-cabinet-e963ac.glb',
    cameraGizmo: './assets/polyfork/camera-gizmo-2d038e.glb',
    noticeboardWallRun: './assets/polyfork/noticeboard-wall-run-1f7ea8.glb',
    // Modelos medievales/fantasia adicionales de la libreria local Polyfork para las 18 estaciones
    openStable: './assets/polyfork/open-stable-dbf2d5.glb',
    dragonRiderApprentice: './assets/polyfork/dragon-rider-apprentice-dee2cd.glb',
    horseTetherRail: './assets/polyfork/horse-tether-rail-b26462.glb',
    marketDrumTower: './assets/polyfork/market-drum-tower-f133f3.glb',
    wallWatchtower: './assets/polyfork/wall-watchtower-721547.glb',
    stageAndFreightOffice: './assets/polyfork/stage-and-freight-office-c5a38a.glb',
    hangingShopSign: './assets/polyfork/hanging-shop-sign-18d2b0.glb',
    alchemyWorkbench: './assets/polyfork/alchemy-workbench-117b73.glb',
    bubblingTripodCauldron: './assets/polyfork/bubbling-tripod-cauldron-124e15.glb',
    tieredBellTower: './assets/polyfork/tiered-bell-tower-e1b706.glb',
    cathedralStatue: './assets/polyfork/cathedral-statue-36eaad.glb',
    guardianLionStatue: './assets/polyfork/guardian-lion-statue-5bde18.glb',
    gardenBirdbath: './assets/polyfork/garden-birdbath-9671de.glb',
    governorAudienceHall: './assets/polyfork/governor-s-audience-hall-a4d777.glb',
    carvedRoostDais: './assets/polyfork/carved-roost-dais-546bd9.glb',
    palisadeFenceSection: './assets/polyfork/palisade-fence-section-471b1b.glb',
    greatsword: './assets/polyfork/greatsword-a956f3.glb',
    warHammer: './assets/polyfork/war-hammer-656ffd.glb',
    pitchTorch: './assets/polyfork/pitch-torch-79d752.glb',
    divinationOrb: './assets/polyfork/divination-orb-115d77.glb',
    brokenStoneColumn: './assets/polyfork/broken-stone-column-c91287.glb',
    brassCandelabra: './assets/polyfork/brass-candelabra-89ab76.glb',
    stoneWell: './assets/polyfork/stone-well-b2dfcd.glb',
    liveryStable: './assets/polyfork/livery-stable-c01ee0.glb',
    stagecoach: './assets/polyfork/stagecoach-94db88.glb',
    terraceStoneStair: './assets/polyfork/terrace-stone-stair-494ef8.glb',
    wildHorse: './assets/polyfork/wild-horse-047e93.glb',
    hiker: './assets/polyfork/hiker-3d1a41.glb',
    fondaLongTable: './assets/polyfork/fonda-long-table-e4aff2.glb'
  },
  animals: {
    deer: './assets/polyfork/forest-deer-fe648d.glb',
    stag: './assets/polyfork/alpine-ibex-base.glb',
    fox: './assets/polyfork/red-fox-5c3bc0.glb',
    horse: './assets/polyfork/wild-horse-047e93.glb',
    wolf: './assets/polyfork/wolf-base.glb',
    alpaca: './assets/polyfork/goat-base.glb',
    rabbit: './assets/polyfork/forest-rabbit-ea2da0.glb',
    chicken: './assets/polyfork/village-chicken-9ba715.glb',
    sheep: './assets/polyfork/sheep-base.glb',
    goat: './assets/polyfork/goat-base.glb',
    crow: './assets/polyfork/pigeon-base.glb',
    bear: './assets/polyfork/black-bear-adbdc7.glb'
  },
  buildings: {
    tent: './assets/stylized/medieval/building_tent_blue.gltf',
    shrine: './assets/stylized/medieval/building_shrine_blue.gltf',
    market: './assets/stylized/medieval/building_market_blue.gltf',
    tower: './assets/stylized/medieval/building_tower_A_blue.gltf',
    watchtower: './assets/stylized/medieval/building_watchtower_blue.gltf',
    townhall: './assets/stylized/medieval/building_townhall_blue.gltf',
    tavern: './assets/stylized/medieval/building_tavern_blue.gltf',
    home: './assets/stylized/medieval/building_home_A_blue.gltf',
    docks: './assets/stylized/medieval/building_docks_blue.gltf',
    watermill: './assets/stylized/medieval/building_watermill_blue.gltf',
    shipyard: './assets/stylized/medieval/building_shipyard_blue.gltf',
    church: './assets/stylized/medieval/building_church_blue.gltf',
    archery: './assets/stylized/medieval/building_archeryrange_blue.gltf',
    blacksmith: './assets/stylized/medieval/building_blacksmith_blue.gltf',
    workshop: './assets/stylized/medieval/building_workshop_blue.gltf',
    windmill: './assets/stylized/medieval/building_windmill_blue.gltf',
    castle: './assets/stylized/medieval/building_castle_blue.gltf',
    cannonTower: './assets/stylized/medieval/building_tower_cannon_blue.gltf'
  }
};

// ── Checkpoint Builders (Richly Dressed Environmental Outposts) ───────────────

// ── Escenografia tematica de cada estacion ───────────────────────────────────
// Marco local: x a la derecha de la camara, -z hacia el fondo. El camino cruza por z ~ 0,
// por eso toda la utileria vive en z <= -3.5 y los edificios al fondo (z ~ -9 a -11).
// Formato: [modelo, altura real (m), x, z, giro, elevacion sobre otro objeto, opciones]
// Ningun modelo se repite entre estaciones.
const STATION_SETS = {
  // 01 Equipa a tu personaje · Las puertas del reino: puerta principal y entrega del equipo del personal interno
  1: [
    [ASSETS.polyfork.villageGatehouse, 7.0, 0, -9.0, 0],
    [ASSETS.polyfork.armourStand, 1.85, -3.0, -4.9, 0.35],
    [ASSETS.polyfork.saddleRack, 1.35, -4.6, -4.4, 0.7],
    [ASSETS.polyfork.adventurerBackpack, 0.65, -1.7, -3.9, 0.3],
    [ASSETS.polyfork.kiteShield, 0.95, -0.9, -4.6, 0.1],
    [ASSETS.polyfork.timberCrate, 0.7, 2.4, -4.3, -0.2],
    [ASSETS.polyfork.timberCrate, 0.55, 2.4, -4.3, 0.45, 0.7],
    [ASSETS.polyfork.fourWheelWagon, 1.8, 4.8, -6.2, 1.57],
    [ASSETS.polyfork.lampPost, 3.1, -5.4, -6.6, 0],
    [ASSETS.polyfork.lampPost, 3.1, 5.4, -7.8, 0]
  ],
  // 02 Consigue tu primer equipamiento · La aldea de los aprendices: recepcion de becarios y primer equipamiento
  2: [
    [ASSETS.polyfork.thatchedCottage, 5.5, -2.4, -9.6, 0.15],
    [ASSETS.polyfork.openStable, 4.4, 4.6, -9.8, -0.3],
    [ASSETS.polyfork.woodenCart, 1.35, 2.2, -5.2, -0.5],
    [ASSETS.polyfork.woodenCrate, 0.65, -0.4, -4.6, 0.25],
    [ASSETS.polyfork.woodenCrate, 0.55, -0.4, -4.6, 0.85, 0.65],
    [ASSETS.polyfork.wovenBasket, 0.45, -1.5, -4.3, 0],
    [ASSETS.polyfork.signpost, 2.2, -4.8, -5.0, 0.45],
    [ASSETS.polyfork.woodenFence, 1.1, 5.2, -6.2, -0.4]
  ],
  // 03 Firma el pergamino · La camara de los pactos: firma del contrato, tramites, nomina y beneficios
  3: [
    [ASSETS.polyfork.gabledFarmhouse, 6.2, 0, -9.6, 0],
    [ASSETS.polyfork.chainedBookLectern, 1.35, -1.5, -4.9, 0.3],
    [ASSETS.polyfork.ironStrongbox, 0.65, 1.9, -4.7, -0.3],
    [ASSETS.polyfork.spellScroll, 0.08, 1.75, -4.7, 0.25, 0.65],
    [ASSETS.polyfork.tableCandleLantern, 0.30, 2.25, -4.7, 0, 0.65]
  ],
  // 04 Descubre el origen del reino · El salon de las leyendas: historia de Bradescard, bienvenida y agenda
  4: [
    [ASSETS.polyfork.villageHall, 8.2, 0, -10.8, 0],
    [ASSETS.polyfork.factionBanner, 4.0, -3.4, -6.6, 0.15],
    [ASSETS.polyfork.factionBanner, 4.0, 3.4, -6.6, -0.15],
    [ASSETS.polyfork.heaterShield, 0.9, -3.4, -5.5, 0.2],
    [ASSETS.polyfork.drapedBanquetTable, 0.78, 0.2, -5.0, 0],
    [ASSETS.polyfork.campaignMapScroll, 0.07, 0.2, -5.0, 0.25, 0.78],
    [ASSETS.polyfork.commanderStool, 0.5, -1.1, -5.0, 1.57],
    [ASSETS.polyfork.commanderStool, 0.5, 1.5, -5.0, -1.57],
    [ASSETS.polyfork.commanderStool, 0.5, 0.2, -6.15, 0]
  ],
  // 05 Desbloquea el mapa · La ciudadela: Humand, recorrido por instalaciones y comedor
  5: [
    [ASSETS.polyfork.twoStoryHouse, 7.8, -2.4, -11.0, 0.12],
    [ASSETS.polyfork.marketDrumTower, 8.4, 4.8, -10.6, -0.25],
    [ASSETS.polyfork.campNoticeBoard, 2.1, -4.6, -6.0, 0.45],
    [ASSETS.polyfork.timberTrestleTable, 0.78, -1.2, -4.9, 0.08],
    [ASSETS.polyfork.breadLoaf, 0.14, -1.6, -4.9, 0.3, 0.78],
    [ASSETS.polyfork.cheeseWedge, 0.12, -0.8, -4.85, 0, 0.78],
    [ASSETS.polyfork.clayBreadOven, 1.7, 2.8, -6.2, -0.5],
    [ASSETS.polyfork.villageWell, 2.4, 1.2, -7.2, 0.2]
  ],
  // 06 Guarda tu progreso · La hoguera: pausa de descanso y punto de guardado alrededor del fuego
  6: [
    [ASSETS.polyfork.canvasWallTent, 3.6, -3.4, -9.4, 0.25],
    [ASSETS.polyfork.canvasRidgeTent, 1.8, 3.6, -9.6, -0.35],
    [ASSETS.polyfork.stoneCampfire, 0.95, 0, -5.4, 0],
    [ASSETS.polyfork.campfireCookTripod, 1.45, 0, -5.4, 0.3],
    [ASSETS.polyfork.hearthLogBench, 0.45, -2.2, -5.2, 0.6],
    [ASSETS.polyfork.hearthLogBench, 0.45, 2.2, -5.2, -0.6],
    [ASSETS.polyfork.splitLogBench, 0.45, 0, -7.1, 0],
    [ASSETS.polyfork.woolRug, 0.02, 0, -4.0, 1.57],
    [ASSETS.polyfork.hammock, 1.5, 5.0, -6.2, -0.5]
  ],
  // 07 Activa tu escudo · El bastion de la proteccion: Proteccion Civil, gestion documental, riesgos y vestimenta
  7: [
    [ASSETS.polyfork.wallWatchtower, 8.0, -5.2, -9.4, 0.25],
    [ASSETS.polyfork.palisadeWall, 2.8, 0.2, -9.6, 0],
    [ASSETS.polyfork.woodenGate, 1.9, 2.8, -9.6, 0],
    [ASSETS.polyfork.palisadeWall, 2.8, 5.4, -9.6, 0],
    [ASSETS.polyfork.stiltedGranary, 5.0, -0.6, -12.6, 0],
    [ASSETS.polyfork.tateShield, 1.5, -2.6, -5.2, 0.3],
    [ASSETS.polyfork.towerShield, 1.4, 3.8, -5.2, -0.3],
    [ASSETS.polyfork.quenchBarrel, 0.78, -1.1, -4.9, 0],
    [ASSETS.polyfork.teokeBucket, 0.45, -0.3, -4.4, 0],
    [ASSETS.polyfork.archiveChest, 0.65, 1.6, -5.0, -0.25],
    [ASSETS.polyfork.campaignJournal, 0.06, 1.6, -5.0, 0.2, 0.65]
  ],
  // 08 Recarga tu vida · La tienda de pociones: Tarjeta Cosmos y Beneficios+ (alquimia, pociones y privilegios)
  8: [
    [ASSETS.polyfork.stageAndFreightOffice, 6.4, 0, -10.4, 0],
    [ASSETS.polyfork.hangingShopSign, 2.2, -3.6, -7.0, 0.35],
    [ASSETS.polyfork.alchemyWorkbench, 1.55, -1.9, -5.2, 0.2],
    [ASSETS.polyfork.bubblingTripodCauldron, 1.55, 1.7, -5.3, -0.2],
    [ASSETS.polyfork.marketStall, 2.4, -4.9, -6.4, 0.45],
    [ASSETS.polyfork.marketStall, 2.4, 4.9, -6.4, -0.45],
    [ASSETS.polyfork.clayStoragePot, 0.55, -3.2, -4.8, 0],
    [ASSETS.polyfork.clayStoragePot, 0.50, 3.0, -4.9, 1.4],
    [ASSETS.polyfork.overflowingChest, 1.0, 0, -5.8, 0],
    [ASSETS.polyfork.jewelCasket, 0.35, -0.6, -4.5, 0.4],
    [ASSETS.polyfork.coinPouch, 0.34, 0.6, -4.5, 0]
  ],
  // 09 Descubre el emblema del reino · El corazon del reino: Talento y Cultura (emblema oficial + braseros + muro cultural)
  9: [
    [ASSETS.polyfork.tieredBellTower, 9.2, 0, -10.8, 0],
    [ASSETS.polyfork.standingBrazier, 1.15, -2.6, -5.6, 0],
    [ASSETS.polyfork.standingBrazier, 1.15, 2.6, -5.6, 0],
    [ASSETS.polyfork.noticeboardWallRun, 2.3, 4.6, -6.8, -0.45],
    [ASSETS.polyfork.flowerBed, 0.45, -4.4, -5.8, 0.25],
    [ASSETS.polyfork.flowerBed, 0.45, 4.4, -5.0, -0.25]
  ],
  // 10 Conoce a tu clan · La casa del gremio: bienvenida del lider y companeros en el salon del gremio
  10: [
    [ASSETS.polyfork.governorAudienceHall, 7.8, 0, -10.8, 0],
    [ASSETS.polyfork.hangingSignboard, 1.9, 4.8, -6.6, -0.3],
    [ASSETS.polyfork.flameBrazier, 0.9, 0, -5.6, 0],
    [ASSETS.polyfork.plankBench, 0.45, -2.0, -5.6, 1.57],
    [ASSETS.polyfork.plankBench, 0.45, 2.0, -5.6, 1.57],
    [ASSETS.polyfork.woodenBarrelTall, 0.95, -5.0, -6.4, 0],
    [ASSETS.polyfork.polyforkBarrel, 0.92, -4.0, -7.0, 0.5],
    [ASSETS.polyfork.trophyCabinet, 2.0, 3.4, -6.8, -0.4]
  ],
  // 11 Recupera tu energia · La taberna: comida y convivencia en la taberna medieval
  11: [
    [ASSETS.polyfork.villageTavern, 7.4, 0, -10.6, 0],
    [ASSETS.polyfork.heavyTimberPicnicTable, 0.8, -0.4, -5.2, 0],
    [ASSETS.polyfork.roastMeat, 0.22, -0.9, -5.2, 0.3, 0.8],
    [ASSETS.polyfork.rusticPie, 0.12, 0.1, -5.2, 0, 0.8],
    [ASSETS.polyfork.wineJug, 0.28, -0.4, -5.45, 0, 0.8],
    [ASSETS.polyfork.paintedTavernaChair, 0.9, -2.1, -5.2, 1.57],
    [ASSETS.polyfork.paintedTavernaChair, 0.9, 1.3, -5.2, -1.57],
    [ASSETS.polyfork.cauldronOnCoals, 1.5, 3.4, -5.8, -0.2]
  ],
  // 12 Forma tu alianza · La arena de desafios: dinamica grupal en la arena de torneo
  12: [
    [ASSETS.polyfork.carvedRoostDais, 3.8, 0, -10.2, 0],
    [ASSETS.polyfork.soldiersTent, 2.6, -5.2, -9.4, 0.4],
    [ASSETS.polyfork.palisadeFenceSection, 2.0, -5.2, -6.4, 0.55],
    [ASSETS.polyfork.palisadeFenceSection, 2.0, 5.2, -6.4, -0.55],
    [ASSETS.polyfork.archeryTarget, 1.55, -3.2, -5.4, 0.4],
    [ASSETS.polyfork.archeryTarget, 1.55, 3.2, -5.4, -0.4],
    [ASSETS.polyfork.weaponRack, 1.65, 4.8, -8.6, -0.45],
    [ASSETS.polyfork.trophyPlinth, 1.3, 0, -5.2, 0],
    [ASSETS.polyfork.greatsword, 1.4, -1.4, -4.8, 0.3],
    [ASSETS.polyfork.warHammer, 1.1, 1.4, -4.8, -0.3],
    [ASSETS.polyfork.torchStake, 1.7, -2.4, -7.2, 0],
    [ASSETS.polyfork.torchStake, 1.7, 2.4, -7.2, 0]
  ],
  // 13 Protege el reino · La torre de vigilancia: Equipos AUTONO, etica, fraude y riesgos
  13: [
    [ASSETS.polyfork.watchtower, 9.2, -3.2, -9.8, 0.2],
    [ASSETS.polyfork.signalBeaconTower, 8.6, 4.2, -10.0, -0.2],
    [ASSETS.polyfork.stoneAltar, 1.0, 0.4, -5.2, 0],
    [ASSETS.polyfork.goldBalanceScale, 0.55, 0.4, -5.2, 0, 1.0],
    [ASSETS.polyfork.spearRack, 1.65, -3.4, -5.4, 0.4],
    [ASSETS.polyfork.pitchTorch, 1.6, -1.4, -6.4, 0],
    [ASSETS.polyfork.pitchTorch, 1.6, 2.2, -6.4, 0],
    [ASSETS.polyfork.lowStoneWall, 0.95, -5.6, -6.6, 0.5],
    [ASSETS.polyfork.lowStoneWall, 0.95, 5.6, -6.6, -0.5]
  ],
  // 14 Desbloquea habilidades · La academia de sabios: capacitacion, claustro y biblioteca
  14: [
    [ASSETS.polyfork.stoneFarmhouse, 7.5, 0, -10.2, 0],
    [ASSETS.polyfork.colonnadeRun, 3.4, -5.0, -7.8, 0.35],
    [ASSETS.polyfork.colonnadeRun, 3.4, 5.0, -7.8, -0.35],
    [ASSETS.polyfork.alcoveBookcase, 2.2, -2.6, -6.8, 0.2],
    [ASSETS.polyfork.alcoveBookcase, 2.2, 2.6, -6.8, -0.2],
    [ASSETS.polyfork.bookshelf, 1.9, 4.6, -5.2, -0.5],
    [ASSETS.polyfork.scrollRack, 1.8, -4.6, -5.2, 0.6],
    [ASSETS.polyfork.spellbook, 0.14, -4.6, -5.2, 0.6, 1.8],
    [ASSETS.polyfork.lecturerPodium, 1.25, 0, -5.0, 0]
  ],
  // 15 Descubre la voz del cliente · El oraculo de las voces: introduccion al NPS en el santuario del oraculo
  15: [
    [ASSETS.polyfork.stoneChapel, 8.2, 0, -10.6, 0],
    [ASSETS.polyfork.divinationOrb, 1.65, 0, -5.2, 0],
    [ASSETS.polyfork.brokenStoneColumn, 3.2, -4.4, -6.4, 0.3],
    [ASSETS.polyfork.brokenStoneColumn, 2.6, 4.4, -6.4, -0.4],
    [ASSETS.polyfork.brassCandelabra, 1.45, -2.2, -6.0, 0],
    [ASSETS.polyfork.brassCandelabra, 1.45, 2.2, -6.0, 0],
    [ASSETS.polyfork.candleSpikeCluster, 0.45, -1.3, -4.7, 0],
    [ASSETS.polyfork.candleSpikeCluster, 0.45, 1.3, -4.7, 0]
  ],
  // 16 Conoce a tus representantes · El consejo de los aliados: sindicato, mesa de dialogo y asamblea
  16: [
    [ASSETS.polyfork.logCabin, 5.4, 0, -10.4, 0],
    [ASSETS.polyfork.rulersThrone, 2.4, 0, -6.8, 0],
    [ASSETS.polyfork.fondaLongTable, 0.85, 0, -4.9, 0],
    [ASSETS.polyfork.graniteBlock, 0.45, -3.4, -5.6, 0.3],
    [ASSETS.polyfork.flowerPlanter, 0.45, -4.4, -7.2, 0],
    [ASSETS.polyfork.flowerPlanter, 0.45, 4.4, -7.2, 0]
  ],
  // 17 Desbloquea tu ruta · El sendero de los 90 dias: Ruta 90, posta del viajero, diligencia e hitos 30-60-90
  17: [
    [ASSETS.polyfork.liveryStable, 5.8, -2.8, -10.4, 0.2],
    [ASSETS.polyfork.windmill, 9.0, 4.6, -10.8, -0.25],
    [ASSETS.polyfork.stagecoach, 2.3, 1.4, -5.8, -0.35],
    [ASSETS.polyfork.trailSignpost, 2.2, -4.4, -4.8, 0.45],
    [ASSETS.polyfork.terraceStoneStair, 1.6, -1.8, -5.4, 0.15]
  ],
  // 18 Nivel completado · El portal de la victoria: gran portal de cierre, podio de honor y corona
  18: [
    [ASSETS.polyfork.tupaTower, 5.8, -6.6, -11.4, 0],
    [ASSETS.polyfork.tupaTower, 5.8, 6.6, -11.4, 0.8],
    [ASSETS.polyfork.portcullis, 5.4, 0, -10.9, 0],
    [ASSETS.polyfork.churchNaveWall, 5.2, -2.7, -10.9, 0],
    [ASSETS.polyfork.churchNaveWall, 5.2, 2.7, -10.9, 0],
    [ASSETS.polyfork.wallTorch, 0.7, -2.7, -10.55, 0, 2.6],
    [ASSETS.polyfork.wallTorch, 0.7, 2.7, -10.55, 0, 2.6],
    [ASSETS.polyfork.chestDais, 0.45, 0, -1.4, 0, 0, { podium: true }],
    [ASSETS.polyfork.chestDais, 0.31, -1.8, -0.9, 0, 0, { podium: true }],
    [ASSETS.polyfork.chestDais, 0.21, 1.8, -0.9, 0, 0, { podium: true }],
    [ASSETS.polyfork.legendaryChest, 0.95, 3.2, -5.2, -0.5],
    [ASSETS.polyfork.crown, 0.26, 3.2, -5.2, -0.5, 0.95]
  ]
};

// Posiciones del podio de campeones en la estacion 18 (deben coincidir con los estrados)
const PODIUM_SLOTS = [
  { ox: 0.0, oz: -1.4, oy: 0.45, rotY: 0 },
  { ox: -1.8, oz: -0.9, oy: 0.31, rotY: 0.25 },
  { ox: 1.8, oz: -0.9, oy: 0.21, rotY: -0.25 }
];

const ROAD_CLEARANCE = 2.7; // media banda transitable visible (~2.5 m) + margen

export async function buildCheckpointStructure(mission, getTerrainY) {
  const g = new THREE.Group();
  g.name = `Checkpoint_${mission.id}_${mission.type}`;
  g.rotation.y = stationYaw(mission);

  const stationMixers = [];
  const set = STATION_SETS[Number(mission.id) === 0 ? 1 : Number(mission.id)] || [];
  let lastBaseShift = 0;

  for (const entry of set) {
    const [path, height, lx, lz0, rotY = 0, lift = 0, opts = {}] = entry;
    // Solo edificios y piezas medianas/grandes proyectan sombra; micro-objetos (< 1.1m) ahorran pase de sombra
    const shouldCastShadow = height >= 1.1;
    const inst = await instantiate(path, height, shouldCastShadow);
    if (!inst) continue;

    // Huella real del modelo ya escalado (radio horizontal aproximado)
    inst.rotation.y = rotY;
    inst.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(inst);
    const size = box.getSize(new THREE.Vector3());
    const radius = 0.5 * Math.max(size.x, size.z);

    // Garantia de paso libre: si el objeto invade la banda del camino se retira hacia el fondo
    let shift = 0;
    if (lift > 0) {
      shift = lastBaseShift; // los objetos apoyados acompanan a su base
    } else if (!opts.podium) {
      const need = ROAD_CLEARANCE + radius * 0.9;
      while (shift < 6.0) {
        const w = stationLocalToWorld(mission, lx, lz0 - shift);
        if (distanceToRoad(w.x, w.z) >= need) break;
        shift += 0.4;
      }
      if (shift >= 6.0) {
        console.warn('Objeto omitido por invadir el camino en estacion', mission.id, path);
        continue;
      }
      lastBaseShift = shift;
    }

    const lz = lz0 - shift;
    const w = stationLocalToWorld(mission, lx, lz);
    const gy = getTerrainY(w.x, w.z);
    inst.position.set(lx, gy + lift, lz);
    g.add(inst);

    // Animacion de reposo (Idle) para personas y animales
    const anims = inst.userData.animations || [];
    if (anims.length) {
      const pick = anims.find(a => /idle/i.test(a.name)) || anims.find(a => /eat/i.test(a.name)) ||
        anims.find(a => !/death|attack|run|walk/i.test(a.name));
      if (pick) {
        const mixer = new THREE.AnimationMixer(inst.children[0] || inst);
        mixer.clipAction(pick).play();
        mixer.update(Math.random() * 2);
        stationMixers.push(mixer);
      }
    }
  }

  // Detalles tematicos ultraligeros (cero PointLight) para reforzar la identidad de estaciones clave
  const mId = Number(mission.id);
  if (mId === 6) {
    // 06 La hoguera: flama emisiva viva
    const fw = stationLocalToWorld(mission, 0, -5.4);
    const fy = getTerrainY(fw.x, fw.z);
    const flameOuter = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.72, 6),
      new THREE.MeshBasicMaterial({ color: 0xff922b, transparent: true, opacity: 0.9 })
    );
    flameOuter.position.set(0, fy + 0.42, -5.4);
    const flameInner = new THREE.Mesh(
      new THREE.ConeGeometry(0.16, 0.48, 5),
      new THREE.MeshBasicMaterial({ color: 0xffe066, transparent: true, opacity: 0.95 })
    );
    flameInner.position.set(0, fy + 0.34, -5.4);
    g.add(flameOuter, flameInner);
  } else if (mId === 8) {
    // 08 La tienda de pociones: brillo esmeralda sobre el caldero
    const cw = stationLocalToWorld(mission, 1.7, -5.3);
    const cy = getTerrainY(cw.x, cw.z);
    const potionGlow = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0x38d9a9, transparent: true, opacity: 0.35, depthWrite: false })
    );
    potionGlow.position.set(1.7, cy + 0.95, -5.3);
    g.add(potionGlow);
  } else if (mId === 9) {
    // 09 El corazon del reino (Talento y Cultura): monolito/estandarte oficial con el emblema de Bradesco
    const ew = stationLocalToWorld(mission, 0, -5.6);
    const ey = getTerrainY(ew.x, ew.z);
    const emblemGroup = new THREE.Group();
    emblemGroup.position.set(0, ey, -5.6);

    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xd8d3c8, roughness: 0.85 });
    const redMat = new THREE.MeshStandardMaterial({ color: BRAND_PALETTE.red, roughness: 0.45 });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0xe6b84c, roughness: 0.35, metalness: 0.35 });

    // Base escalonada de piedra
    const base1 = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.30, 0.28, 8), stoneMat);
    base1.position.y = 0.14;
    base1.receiveShadow = true;
    const base2 = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.88, 0.85, 8), stoneMat);
    base2.position.y = 0.70;
    base2.castShadow = true;
    base2.receiveShadow = true;
    emblemGroup.add(base1, base2);

    // Medallon heraldico rojo con aro dorado
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.92, 0.08, 10, 28), goldMat);
    ring.position.y = 2.05;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.88, 0.14, 24), redMat);
    disc.rotation.x = Math.PI / 2;
    disc.position.y = 2.05;
    disc.castShadow = true;
    emblemGroup.add(ring, disc);

    // Simbolo oficial Bradesco en ambas caras del medallon
    const logoTex = new THREE.TextureLoader().load('./assets/branding/BRADESCO_SIMBOLO_2D_fdo_transparente.png');
    logoTex.colorSpace = THREE.SRGBColorSpace;
    const logoMat = new THREE.MeshBasicMaterial({ map: logoTex, transparent: true });
    const logoFront = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), logoMat);
    logoFront.position.set(0, 2.05, 0.085);
    const logoBack = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 1.15), logoMat);
    logoBack.position.set(0, 2.05, -0.085);
    logoBack.rotation.y = Math.PI;
    emblemGroup.add(logoFront, logoBack);

    g.add(emblemGroup);
  } else if (mId === 15) {
    // 15 El oraculo de las voces (NPS): aura luminosa en el orbe
    const ow = stationLocalToWorld(mission, 0, -5.2);
    const oy = getTerrainY(ow.x, ow.z);
    const aura = new THREE.Mesh(
      new THREE.SphereGeometry(0.44, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0x74c0fc, transparent: true, opacity: 0.28, depthWrite: false })
    );
    aura.position.set(0, oy + 1.32, -5.2);
    g.add(aura);
  } else if (mId === 17) {
    // 17 El sendero de los 90 dias (Ruta 90): 3 hitos progresivos 30 · 60 · 90
    const milestones = [
      { label: '30', lx: -3.2, lz: -4.4, h: 1.05, color: '#e6b84c' },
      { label: '60', lx: -0.4, lz: -4.6, h: 1.35, color: '#e67e22' },
      { label: '90', lx: 3.4, lz: -4.8, h: 1.65, color: '#cc092f' }
    ];
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x7a756c, roughness: 0.9 });
    for (const ms of milestones) {
      const mw = stationLocalToWorld(mission, ms.lx, ms.lz);
      const my = getTerrainY(mw.x, mw.z);
      const mg = new THREE.Group();
      mg.position.set(ms.lx, my, ms.lz);

      const post = new THREE.Mesh(new THREE.BoxGeometry(0.46, ms.h, 0.28), stoneMat);
      post.position.y = ms.h * 0.5;
      post.castShadow = true;
      post.receiveShadow = true;
      mg.add(post);

      const c = document.createElement('canvas');
      c.width = 128; c.height = 128;
      const ctx = c.getContext('2d');
      ctx.fillStyle = ms.color;
      ctx.fillRect(0, 0, 128, 128);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 6;
      ctx.strokeRect(6, 6, 116, 116);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 54px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ms.label, 64, 52);
      ctx.font = 'bold 20px sans-serif';
      ctx.fillText('DÍAS', 64, 96);

      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      const plaque = new THREE.Mesh(
        new THREE.PlaneGeometry(0.42, 0.42),
        new THREE.MeshBasicMaterial({ map: tex })
      );
      plaque.position.set(0, ms.h - 0.30, 0.145);
      mg.add(plaque);
      g.add(mg);
    }
  }

  g.userData.mixers = stationMixers;
  return g;
}


// ── Ultra-Performance GPU Instanced Mesh Generator ───────────────────────────
const instancedMaterialCache = new Map();

async function createInstancedGroup(path, transforms) {
  if (!transforms || !transforms.length) return null;
  const gltf = await loadModel(path);
  if (!gltf || !gltf.scene) return null;

  gltf.scene.updateMatrixWorld(true);
  const sceneBox = new THREE.Box3().setFromObject(gltf.scene);
  if (sceneBox.isEmpty()) return null;

  const sizeY = Math.max(0.001, sceneBox.max.y - sceneBox.min.y);
  const centerX = (sceneBox.max.x + sceneBox.min.x) * 0.5;
  const centerZ = (sceneBox.max.z + sceneBox.min.z) * 0.5;
  const offsetY = -sceneBox.min.y;
  const isFlatPath = sizeY < 0.25;
  let maxInstHeight = 0;
  for (let i = 0; i < transforms.length; i++) {
    if (transforms[i].height > maxInstHeight) maxInstHeight = transforms[i].height;
  }
  // Solo arboles (>= 2.2m) proyectan sombra; hierba, flores, helechos, arbustos y piedras bajas no saturan el shadow map
  const castsTreeShadow = !isFlatPath && maxInstHeight >= 2.2;

  const meshEntries = [];
  const rootInverse = new THREE.Matrix4().copy(gltf.scene.matrixWorld).invert();
  gltf.scene.traverse(child => {
    if (child.isMesh && child.geometry) {
      const relMatrix = new THREE.Matrix4().multiplyMatrices(rootInverse, child.matrixWorld);
      meshEntries.push({ mesh: child, relMatrix });
    }
  });
  if (!meshEntries.length) return null;

  const dummy = new THREE.Object3D();
  const subDummy = new THREE.Object3D();
  dummy.add(subDummy);
  const finalMat = new THREE.Matrix4();

  const buildSingleInstanced = (entry, entryIdx) => {
    const matKey = `${path}::${entryIdx}`;
    let mat = instancedMaterialCache.get(matKey);
    if (!mat) {
      mat = entry.mesh.material.clone();
      if (entry.mesh.geometry?.attributes?.color) {
        mat.vertexColors = true;
      }
      mat.roughness = 0.85;
      mat.metalness = 0.0;
      mat.envMapIntensity = 0.0;
      instancedMaterialCache.set(matKey, mat);
    }

    const instancedMesh = new THREE.InstancedMesh(entry.mesh.geometry, mat, transforms.length);
    instancedMesh.castShadow = castsTreeShadow;
    instancedMesh.receiveShadow = true;

    for (let i = 0; i < transforms.length; i++) {
      const t = transforms[i];
      const scale = t.height / sizeY;
      const sx = scale * (t.scaleX || 1);
      const sz = scale * (t.scaleZ || 1);
      const yPos = isFlatPath ? (offsetY * scale + 0.015) : ((offsetY - 0.03) * scale);

      subDummy.position.set(-centerX * sx, yPos, -centerZ * sz);
      subDummy.scale.set(sx, scale, sz);

      dummy.position.set(t.pos[0], t.pos[1], t.pos[2]);
      dummy.rotation.y = t.rotY || 0;
      dummy.rotation.x = t.tiltX || 0;
      dummy.rotation.z = t.tiltZ || 0;
      dummy.updateMatrixWorld(true);
      subDummy.updateMatrixWorld(true);

      finalMat.multiplyMatrices(subDummy.matrixWorld, entry.relMatrix);
      instancedMesh.setMatrixAt(i, finalMat);
    }

    instancedMesh.instanceMatrix.needsUpdate = true;
    instancedMesh.computeBoundingBox();
    instancedMesh.computeBoundingSphere();
    return instancedMesh;
  };

  if (meshEntries.length === 1) {
    return buildSingleInstanced(meshEntries[0], 0);
  }

  const holder = new THREE.Group();
  for (let i = 0; i < meshEntries.length; i++) {
    holder.add(buildSingleInstanced(meshEntries[i], i));
  }
  return holder;
}

// ── Minecraft-Style Spatial Chunk World Streamer with Frustum Culling ────────

export class ProgressiveWorldStreamer {
  constructor(scene, missions, getTerrainY, trailPoints = []) {
    this.scene = scene;
    this.missions = missions;
    this.getTerrainY = getTerrainY;
    this.trailPoints = trailPoints;
    this.mixers = [];
    this.birds = [];

    // 60 Spatial Chunks (10 columns x 6 rows across 1560x960 extended continent)
    this.chunkCols = 10;
    this.chunkRows = 6;
    this.minX = -680;
    this.maxX = 880;
    this.minZ = -480;
    this.maxZ = 480;
    this.chunkW = (this.maxX - this.minX) / this.chunkCols;
    this.chunkD = (this.maxZ - this.minZ) / this.chunkRows;

    this.chunks = [];
    for (let c = 0; c < this.chunkCols; c++) {
      this.chunks[c] = [];
      for (let r = 0; r < this.chunkRows; r++) {
        const cx = this.minX + (c + 0.5) * this.chunkW;
        const cz = this.minZ + (r + 0.5) * this.chunkD;
        const cy = this.getTerrainY(cx, cz);
        const group = new THREE.Group();
        group.name = `Chunk_${c}_${r}`;
        this.chunks[c][r] = {
          col: c,
          row: r,
          cx,
          cz,
          cy,
          group,
          buckets: new Map()
        };
      }
    }

    this.prepareEntities();
  }

  getChunk(x, z) {
    const col = THREE.MathUtils.clamp(Math.floor((x - this.minX) / this.chunkW), 0, this.chunkCols - 1);
    const row = THREE.MathUtils.clamp(Math.floor((z - this.minZ) / this.chunkD), 0, this.chunkRows - 1);
    return this.chunks[col][row];
  }

  prepareEntities() {
    // ── Collision Guard & Safe Zone Validator ───────────────────────────────
    const placedColliders = [];

    const isStationClearing = (x, z) => {
      for (const m of this.missions) {
        if (m.hidden) continue;
        const dx = x - m.x, dz = z - m.z;
        const yaw = stationYaw(m);
        const c = Math.cos(yaw), sn = Math.sin(yaw);
        // Marco local de la estacion: lx lateral, lz profundidad
        const lx = dx * c - dz * sn;
        const lz = dx * sn + dz * c;

        // 1. Nucleo protegido: Plaza frontal, area de transito de aventureros y fachada
        if (lz > -11.5 && lz < 9.0 && Math.abs(lx) < 7.5) return true;

        // 2. Corredor de vision de la camara: Evita arboles tapando la escena de la estacion
        if (lz >= 8.5 && lz <= 16.0 && Math.abs(lx) < 6.5) return true;

        // 3. Buffer de seguridad radial en el centro de la estacion
        const coreRad = (m.id === 18 || m.type === 'castle') ? 14.0 : 8.0;
        if (Math.hypot(dx, dz) < coreRad) return true;
      }
      return false;
    };

    const canSpawnAt = (x, z, radius = 2.0) => {
      // 1. Never spawn inside or near station core plazas
      if (isStationClearing(x, z)) return false;

      // 2. Keep clear of the walking trail path
      if (this.trailPoints && this.trailPoints.length) {
        for (let i = 0; i < this.trailPoints.length; i++) {
          const pt = this.trailPoints[i];
          if (Math.hypot(x - pt.x, z - (pt.z !== undefined ? pt.z : pt.y)) < (radius + 4.2)) return false;
        }
      }

      // 3. Collision Guard: Ensure no overlap with any other placed entity
      for (let i = 0; i < placedColliders.length; i++) {
        const c = placedColliders[i];
        if (Math.hypot(x - c.x, z - c.z) < (radius + c.r)) {
          return false; // Collision detected!
        }
      }

      // Register collision footprint
      placedColliders.push({ x, z, r: radius });
      return true;
    };

    const addInstance = (path, height, pos, rotY, scaleX = 1, scaleZ = 1, tiltX = 0, tiltZ = 0) => {
      const chunk = this.getChunk(pos[0], pos[2]);
      if (!chunk.buckets.has(path)) {
        chunk.buckets.set(path, []);
      }
      chunk.buckets.get(path).push({ height, pos, rotY, scaleX, scaleZ, tiltX, tiltZ });
    };

    let seedIdx = 1;

    // Helper: Cauce del río continuo para delimitar la zona de ribera
    const getRiverZCoord = (rx) => {
      const RIVER_PTS = [
        [-155, -15],
        [-125, -20],
        [-70, -26],
        [-20, -32],
        [35, -28],
        [80, -20],
        [82, -45]
      ];
      if (rx <= RIVER_PTS[0][0]) return RIVER_PTS[0][1];
      if (rx >= RIVER_PTS[RIVER_PTS.length - 1][0]) return RIVER_PTS[RIVER_PTS.length - 1][1];
      for (let i = 0; i < RIVER_PTS.length - 1; i++) {
        if (rx >= RIVER_PTS[i][0] && rx <= RIVER_PTS[i + 1][0]) {
          const t = (rx - RIVER_PTS[i][0]) / (RIVER_PTS[i + 1][0] - RIVER_PTS[i][0]);
          const s = t * t * (3 - 2 * t);
          return RIVER_PTS[i][1] + (RIVER_PTS[i + 1][1] - RIVER_PTS[i][1]) * s;
        }
      }
      return -20;
    };

    // ── Clasificador de Sectores del Mapa tipo Minecraft ────────────────────
    const getSectorAt = (x, z, y) => {
      // 1. Ribera Fluvial y Humedales (Cerca del río o lago)
      const nearRiver = (x >= -165 && x <= 95 && Math.abs(z - getRiverZCoord(x)) < 24.0);
      const nearLake = (Math.hypot((x - 110) * 0.7, z + 150) < 55.0);
      if (nearRiver || nearLake) return 'river_wetland';

      // 2. Sector Oeste: Robledal Frondoso y Praderas (Oak Forest & Plains)
      if (x < -120) return 'oak_forest';

      // 3. Sector Central: Gran Taiga de Pinos y Abetos (Pine & Spruce Taiga)
      if (x >= -120 && x < 285) return 'pine_taiga';

      // 4. Sector Este: Bosque de Altura y Cumbres (Highland Mountain Woods)
      return 'highland_woods';
    };

    // Paletas temáticas equilibradas por Biomas estilo Minecraft (100% Árboles vivos, sotobosque 3D real y rocas)
    const SECTOR_PALETTES = {
      // Sector 1: Praderas, Abedulares y Robles (Sector Oeste - Stn 00, 01, 02)
      // Mezcla armoniosa de Abedules blancos, Pinos verdes altos, Robles y Cipreses
      oak_forest: {
        mothers: [
          ASSETS.trees[13], // birch-tree-181b33.glb (Abedul tronco blanco y hojas verdes vivas)
          ASSETS.trees[15], // broadleaf-oak-997c22.glb (Roble natural de copa frondosa verde)
          ASSETS.trees[14], // tall-pine-tree-ab4108.glb (Pino verde alto natural)
          ASSETS.trees[6],  // Tree_3_A_Color1.gltf (Ciprés/álamo cónico estilizado)
          ASSETS.trees[0],  // Tree_1_A_Color1.gltf (Roble estilizado verde vivo)
          ASSETS.trees[5]   // Tree_2_C_Color1.gltf (Conífera verde alta estilizada)
        ],
        children: [
          ASSETS.trees[13], // Abedul
          ASSETS.trees[1],  // Roble mediano Tree_1_B
          ASSETS.trees[6],  // Ciprés cónico Tree_3_A
          ASSETS.trees[3],  // Pino estilizado Tree_2_A
          ASSETS.trees[15], // Roble natural
          ASSETS.trees[17]  // Pino joven young-pine
        ],
        saplings: [
          ASSETS.trees[13], // Abedul retoño
          ASSETS.trees[17], // Pino joven
          ASSETS.trees[1]   // Roble joven
        ],
        understory: [
          ASSETS.bushes[0], // round-bush-cd2ac0.glb (Arbusto globular frondoso verde)
          ASSETS.bushes[1], // bush-8bb596.glb (Arbusto silvestre verde denso)
          ASSETS.bushes[2], // fern-plant-1559b8.glb (Helecho silvestre verde)
          ASSETS.bushes[3], // grass-tuft-a40a08.glb (Mechón de hierba)
          ASSETS.bushes[4], // wildflower-68d3a1.glb (Flores silvestres campestres)
          ASSETS.bushes[5]  // azalea-bush-7bb14d.glb (Arbusto en flor azalea)
        ],
        rocks: [ASSETS.rocks[0], ASSETS.rocks[1]] // Rock_1_A, Rock_1_E
      },

      // Sector 2: Bosque Templado, Ribera Fluvial y Sauces Llorones (Stn 03, 05, 06, 07)
      river_wetland: {
        mothers: [
          ASSETS.trees[11], // Tree_6_A_Color1.gltf (Sauce llorón verde estilizado)
          ASSETS.trees[16], // maple-tree-65fa12.glb (Arce frondoso verde)
          ASSETS.trees[6],  // Tree_3_A_Color1.gltf (Árbol cónico alto de ribera)
          ASSETS.trees[7],  // Tree_3_B_Color1.gltf (Árbol cónico de ribera B)
          ASSETS.trees[13]  // Abedul ribereño
        ],
        children: [
          ASSETS.trees[11], // Sauce
          ASSETS.trees[8],  // Tree_3_C
          ASSETS.trees[16], // Arce
          ASSETS.trees[13], // Abedul
          ASSETS.trees[1]   // Roble
        ],
        saplings: [
          ASSETS.trees[11],
          ASSETS.trees[13],
          ASSETS.trees[8]
        ],
        understory: [
          ASSETS.bushes[2], // fern-plant-1559b8.glb (Helecho silvestre verde vivo)
          ASSETS.bushes[0], // round-bush-cd2ac0.glb (Arbusto globular)
          ASSETS.bushes[3], // grass-tuft-a40a08.glb (Mechón de hierba)
          ASSETS.bushes[4]  // wildflower-68d3a1.glb (Flores silvestres)
        ],
        rocks: [ASSETS.rocks[1], ASSETS.rocks[3]] // Rock_1_E, Rock_3_A
      },

      // Sector 3: Gran Taiga de Pinos y Coníferas Verdes (Stn 04, 08, 09, 10)
      pine_taiga: {
        mothers: [
          ASSETS.trees[14], // tall-pine-tree-ab4108.glb (Pino verde natural imponente)
          ASSETS.trees[5],  // Tree_2_C_Color1.gltf (Pino estilizado C)
          ASSETS.trees[4],  // Tree_2_B_Color1.gltf (Pino estilizado B)
          ASSETS.trees[3]   // Tree_2_A_Color1.gltf (Pino estilizado A)
        ],
        children: [
          ASSETS.trees[14], // Pino natural
          ASSETS.trees[17], // young-pine-0d7695.glb (Pino joven)
          ASSETS.trees[3],  // Pino A
          ASSETS.trees[4],  // Pino B
          ASSETS.trees[5]   // Pino C
        ],
        saplings: [
          ASSETS.trees[17],
          ASSETS.trees[3]
        ],
        understory: [
          ASSETS.bushes[0], // round-bush-cd2ac0.glb
          ASSETS.bushes[1], // bush-8bb596.glb
          ASSETS.bushes[3], // grass-tuft-a40a08.glb
          ASSETS.bushes[6]  // berry-bush-ee4812.glb (Arbusto con bayas)
        ],
        rocks: [ASSETS.rocks[2], ASSETS.rocks[0]] // Rock_2_A, Rock_1_A
      },

      // Sector 4: Bosque de Altura y Cumbres (Highland Mountain Woods - Stn 11, 12, 13)
      highland_woods: {
        mothers: [
          ASSETS.trees[12], // Tree_7_A_Color1.gltf (Árbol colosal denso)
          ASSETS.trees[10], // Tree_5_A_Color1.gltf (Árbol verde vivo estilizado)
          ASSETS.trees[14], // tall-pine-tree
          ASSETS.trees[5]   // Tree_2_C
        ],
        children: [
          ASSETS.trees[10],
          ASSETS.trees[12],
          ASSETS.trees[3],
          ASSETS.trees[17],
          ASSETS.trees[14]
        ],
        saplings: [
          ASSETS.trees[10],
          ASSETS.trees[17],
          ASSETS.trees[3]
        ],
        understory: [
          ASSETS.bushes[0], // round-bush-cd2ac0.glb
          ASSETS.bushes[3], // grass-tuft-a40a08.glb
          ASSETS.bushes[4], // wildflower-68d3a1.glb
          ASSETS.bushes[6]  // berry-bush-ee4812.glb
        ],
        rocks: [ASSETS.rocks[4], ASSETS.rocks[2]] // Rock_5_A, Rock_2_A
      }
    };

    // ── 0. Arboledas y Cinturones Boscosos Envolventes de las Estaciones ──────
    // Genera arboledas frondosas en semicírculo detrás del edificio principal y en los flancos,
    // garantizando CERO colisiones con el edificio, utilería, camino y corredor de cámara.
    const STATION_SURROUNDING_OFFSETS = [
      // Fila 1 Trasera (Inmediatamente detrás del edificio principal)
      { lx: -4.8, lz: -12.5, r: 1.8, isMother: false },
      { lx: 4.8, lz: -12.5, r: 1.8, isMother: false },
      { lx: -7.8, lz: -13.0, r: 2.0, isMother: true },
      { lx: 7.8, lz: -13.0, r: 2.0, isMother: true },

      // Fila 2 Trasera (Canopia media detrás del edificio)
      { lx: -2.8, lz: -16.2, r: 2.2, isMother: true },
      { lx: 0.0, lz: -17.5, r: 2.4, isMother: true },
      { lx: 2.8, lz: -16.2, r: 2.2, isMother: true },
      { lx: -6.5, lz: -16.8, r: 2.0, isMother: false },
      { lx: 6.5, lz: -16.8, r: 2.0, isMother: false },

      // Fila 3 Trasera (Cresta de bosque profundo)
      { lx: -10.5, lz: -20.5, r: 2.2, isMother: true },
      { lx: -4.5, lz: -21.5, r: 2.2, isMother: true },
      { lx: 0.0, lz: -22.5, r: 2.4, isMother: true },
      { lx: 4.5, lz: -21.5, r: 2.2, isMother: true },
      { lx: 10.5, lz: -20.5, r: 2.2, isMother: true },

      // Fila 4 Trasera (Telón de fondo exterior)
      { lx: -14.0, lz: -24.5, r: 2.2, isMother: true },
      { lx: -8.0, lz: -25.5, r: 2.2, isMother: true },
      { lx: 0.0, lz: -26.5, r: 2.4, isMother: true },
      { lx: 8.0, lz: -25.5, r: 2.2, isMother: true },
      { lx: 14.0, lz: -24.5, r: 2.2, isMother: true },

      // Flanco Izquierdo (Enmarcado lateral)
      { lx: -9.5, lz: -8.5, r: 1.9, isMother: false },
      { lx: -10.0, lz: -4.0, r: 1.9, isMother: false },
      { lx: -10.5, lz: 0.5, r: 1.8, isMother: false },
      { lx: -13.5, lz: -6.5, r: 2.0, isMother: true },
      { lx: -14.5, lz: -11.0, r: 2.0, isMother: true },
      { lx: -15.0, lz: -1.5, r: 1.9, isMother: false },

      // Flanco Derecho (Enmarcado lateral)
      { lx: 9.5, lz: -8.5, r: 1.9, isMother: false },
      { lx: 10.0, lz: -4.0, r: 1.9, isMother: false },
      { lx: 10.5, lz: 0.5, r: 1.8, isMother: false },
      { lx: 13.5, lz: -6.5, r: 2.0, isMother: true },
      { lx: 14.5, lz: -11.0, r: 2.0, isMother: true },
      { lx: 15.0, lz: -1.5, r: 1.9, isMother: false }
    ];

    const SHRUB_LOCAL_OFFSETS = [
      { dx: 1.6, dz: 0.4 },
      { dx: -1.4, dz: 1.1 },
      { dx: 0.7, dz: -1.5 }
    ];

    for (const m of this.missions) {
      if (m.hidden) continue;
      const set = STATION_SETS[Number(m.id) === 0 ? 1 : Number(m.id)] || [];
      const sectorKey = getSectorAt(m.x, m.z, m.baseY || 0);
      const palette = SECTOR_PALETTES[sectorKey] || SECTOR_PALETTES.oak_forest;

      for (const cand of STATION_SURROUNDING_OFFSETS) {
        const w = stationLocalToWorld(m, cand.lx, cand.lz);
        const wy = this.getTerrainY(w.x, w.z);
        if (wy < -0.2 || wy > 40.0) continue;

        // 1. Distancia minima estricta al camino
        if (distanceToRoad(w.x, w.z) < 4.2) continue;

        // 2. Proteccion estricta de la plaza y linea de vista de la camara
        if (cand.lz > -2.0 && Math.abs(cand.lx) < 7.5) continue;
        if (cand.lz > 1.0 && Math.abs(cand.lx) < 7.0) continue;

        // 3. Verificacion anticolision con cada pieza de la estacion (edificio y utileria)
        let hitProp = false;
        for (const p of set) {
          const pw = stationLocalToWorld(m, p[2], p[3]);
          const pRadius = (p[1] > 5.0) ? 3.5 : 1.2;
          if (Math.hypot(w.x - pw.x, w.z - pw.z) < (cand.r + pRadius + 0.8)) {
            hitProp = true;
            break;
          }
        }
        if (hitProp) continue;

        // 4. Verificacion de espacio con otros arboles colocados
        let hitTree = false;
        for (let i = 0; i < placedColliders.length; i++) {
          const c = placedColliders[i];
          if (Math.hypot(w.x - c.x, w.z - c.z) < (cand.r + c.r)) {
            hitTree = true;
            break;
          }
        }
        if (hitTree) continue;

        // Instanciar arbol segun estrato y bioma
        const treeModel = cand.isMother
          ? palette.mothers[Math.floor(seeded(seedIdx++) * palette.mothers.length)]
          : palette.children[Math.floor(seeded(seedIdx++) * palette.children.length)];

        const height = cand.isMother
          ? THREE.MathUtils.lerp(8.5, 11.8, seeded(seedIdx++))
          : THREE.MathUtils.lerp(5.2, 7.8, seeded(seedIdx++));

        const scaleXZ = THREE.MathUtils.lerp(0.92, 1.22, seeded(seedIdx++));
        const rotY = seeded(seedIdx++) * Math.PI * 2;
        const tiltX = (seeded(seedIdx++) - 0.5) * 0.05;
        const tiltZ = (seeded(seedIdx++) - 0.5) * 0.05;

        addInstance(treeModel, height, [w.x, wy, w.z], rotY, scaleXZ, scaleXZ, tiltX, tiltZ);
        placedColliders.push({ x: w.x, z: w.z, r: cand.r });

        // Sotobosque natural al pie del arbol (arbusto o flor silvestre)
        for (const sh of SHRUB_LOCAL_OFFSETS) {
          const sx = w.x + sh.dx;
          const sz = w.z + sh.dz;
          const sy = this.getTerrainY(sx, sz);
          if (sy > -0.2 && distanceToRoad(sx, sz) >= 3.8) {
            let hitOther = false;
            for (let i = 0; i < placedColliders.length; i++) {
              const c = placedColliders[i];
              if (Math.hypot(sx - c.x, sz - c.z) < (0.8 + c.r)) { hitOther = true; break; }
            }
            if (!hitOther) {
              const shrubModel = palette.understory[Math.floor(seeded(seedIdx++) * palette.understory.length)];
              const sHeight = THREE.MathUtils.lerp(0.85, 1.40, seeded(seedIdx++));
              addInstance(shrubModel, sHeight, [sx, sy, sz], seeded(seedIdx++) * Math.PI * 2);
              placedColliders.push({ x: sx, z: sz, r: 0.8 });
              break;
            }
          }
        }
      }
    }

    // ── 1. Arboledas Orgánicas Zonificadas por Sector (Sin colisiones, 3 estratos) ──
    for (let g = 0; g < 320; g++) {
      const gx = -350 + seeded(seedIdx++) * 840;
      const gz = -190 + seeded(seedIdx++) * 380;
      const gy = this.getTerrainY(gx, gz);
      if (gy < -0.3 || gy > 36.0) continue;

      // Validación estricta anticolisión para el árbol patriarca
      if (!canSpawnAt(gx, gz, 3.0)) continue;

      const sectorKey = getSectorAt(gx, gz, gy);
      const palette = SECTOR_PALETTES[sectorKey];

      // Estrato 1: Árbol Patriarca / Madre Central (8.5m a 11.2m, porte majestuoso y verde)
      const motherModel = palette.mothers[Math.floor(seeded(seedIdx++) * palette.mothers.length)];
      const motherHeight = THREE.MathUtils.lerp(8.5, 11.2, seeded(seedIdx++));
      const motherScaleXZ = THREE.MathUtils.lerp(0.95, 1.30, seeded(seedIdx++));
      addInstance(motherModel, motherHeight, [gx, gy, gz], seeded(seedIdx++) * Math.PI * 2, motherScaleXZ, motherScaleXZ);

      // Estrato 2: 3 a 5 Árboles Jóvenes orbitando (4.5m a 6.8m)
      const childCount = 3 + Math.floor(seeded(seedIdx++) * 3);
      for (let c = 0; c < childCount; c++) {
        const angle = seeded(seedIdx++) * Math.PI * 2;
        const rad = 3.8 + seeded(seedIdx++) * 8.0;
        const tx = gx + Math.cos(angle) * rad;
        const tz = gz + Math.sin(angle) * rad;
        const ty = this.getTerrainY(tx, tz);
        if (ty < -0.3 || ty > 38.0) continue;

        if (!canSpawnAt(tx, tz, 2.2)) continue; // Evita superposición entre árboles

        const childModel = palette.children[Math.floor(seeded(seedIdx++) * palette.children.length)];
        const childHeight = THREE.MathUtils.lerp(4.5, 6.8, seeded(seedIdx++));
        const childScaleXZ = THREE.MathUtils.lerp(0.85, 1.18, seeded(seedIdx++));
        const tiltX = (seeded(seedIdx++) - 0.5) * 0.08;
        const tiltZ = (seeded(seedIdx++) - 0.5) * 0.08;
        addInstance(childModel, childHeight, [tx, ty, tz], seeded(seedIdx++) * Math.PI * 2, childScaleXZ, childScaleXZ, tiltX, tiltZ);
      }

      // Estrato 3: 1 a 2 Arbolitos Retoños / Árboles pequeños (2.4m a 3.6m) en el linde
      const saplingCount = 1 + Math.floor(seeded(seedIdx++) * 2);
      for (let s = 0; s < saplingCount; s++) {
        const sAngle = seeded(seedIdx++) * Math.PI * 2;
        const sRad = 5.5 + seeded(seedIdx++) * 5.0;
        const sx = gx + Math.cos(sAngle) * sRad;
        const sz = gz + Math.sin(sAngle) * sRad;
        const sy = this.getTerrainY(sx, sz);
        if (sy < -0.3 || sy > 38.0) continue;

        if (!canSpawnAt(sx, sz, 1.6)) continue;

        const saplingModel = palette.saplings[Math.floor(seeded(seedIdx++) * palette.saplings.length)];
        const saplingHeight = THREE.MathUtils.lerp(2.4, 3.6, seeded(seedIdx++));
        const saplingScaleXZ = THREE.MathUtils.lerp(0.80, 1.10, seeded(seedIdx++));
        addInstance(saplingModel, saplingHeight, [sx, sy, sz], seeded(seedIdx++) * Math.PI * 2, saplingScaleXZ, saplingScaleXZ);
      }

      // Sotobosque natural al pie del grupo (Arbustos esféricos verdes de 0.8m a 1.4m)
      const bushCount = 4 + Math.floor(seeded(seedIdx++) * 3);
      for (let b = 0; b < bushCount; b++) {
        const bAngle = seeded(seedIdx++) * Math.PI * 2;
        const bRad = 1.6 + seeded(seedIdx++) * 6.5;
        const bx = gx + Math.cos(bAngle) * bRad;
        const bz = gz + Math.sin(bAngle) * bRad;
        const by = this.getTerrainY(bx, bz);
        if (by > -0.3 && canSpawnAt(bx, bz, 0.9)) {
          const bushModel = palette.understory[Math.floor(seeded(seedIdx++) * palette.understory.length)];
          const bHeight = THREE.MathUtils.lerp(0.80, 1.45, seeded(seedIdx++));
          addInstance(bushModel, bHeight, [bx, by, bz], seeded(seedIdx++) * Math.PI * 2);
        }
      }

      // Rocas estilizadas del bioma (50% probabilidad)
      if (seeded(seedIdx++) > 0.50) {
        const rx = gx + (seeded(seedIdx++) - 0.5) * 7.0;
        const rz = gz + (seeded(seedIdx++) - 0.5) * 7.0;
        const ry = this.getTerrainY(rx, rz);
        if (ry > -0.3 && canSpawnAt(rx, rz, 1.4)) {
          const rockModel = palette.rocks[Math.floor(seeded(seedIdx++) * palette.rocks.length)];
          const rHeight = THREE.MathUtils.lerp(0.7, 1.6, seeded(seedIdx++));
          addInstance(rockModel, rHeight, [rx, ry, rz], seeded(seedIdx++) * Math.PI * 2);
        }
      }
    }

    // ── 2. Bosques Exteriores Orgánicos (Transición natural sin bordes rectangulares) ──
    const rimTrees = [
      ASSETS.trees[14],
      ASSETS.trees[5],
      ASSETS.trees[13],
      ASSETS.trees[12],
      ASSETS.trees[0],
      ASSETS.trees[15]
    ];

    // Dispersión orgánica en la pradera exterior para evitar cortes rectangulares de vegetación
    for (let o = 0; o < 240; o++) {
      const ox = -640 + seeded(seedIdx++) * 1480;
      const oz = -440 + seeded(seedIdx++) * 880;
      // Solo poblar el anillo exterior fuera del núcleo central para continuar el bosque naturalmente
      if (ox > -340 && ox < 490 && oz > -185 && oz < 185) continue;
      const oy = this.getTerrainY(ox, oz);
      if (oy < -0.3 || !canSpawnAt(ox, oz, 3.2)) continue;

      const model = rimTrees[Math.floor(seeded(seedIdx++) * rimTrees.length)];
      const height = THREE.MathUtils.lerp(7.5, 11.8, seeded(seedIdx++));
      const scaleXZ = THREE.MathUtils.lerp(0.90, 1.32, seeded(seedIdx++));
      addInstance(model, height, [ox, oy, oz], seeded(seedIdx++) * Math.PI * 2, scaleXZ, scaleXZ);

      // 1 a 2 árboles acompañantes por grupo exterior
      const subCount = 1 + Math.floor(seeded(seedIdx++) * 2);
      for (let sc = 0; sc < subCount; sc++) {
        const ang = seeded(seedIdx++) * Math.PI * 2;
        const rad = 4.5 + seeded(seedIdx++) * 9.0;
        const sx = ox + Math.cos(ang) * rad;
        const sz = oz + Math.sin(ang) * rad;
        const sy = this.getTerrainY(sx, sz);
        if (sy >= -0.3 && canSpawnAt(sx, sz, 2.2)) {
          const subModel = rimTrees[Math.floor(seeded(seedIdx++) * rimTrees.length)];
          const subH = THREE.MathUtils.lerp(4.8, 8.2, seeded(seedIdx++));
          addInstance(subModel, subH, [sx, sy, sz], seeded(seedIdx++) * Math.PI * 2, 1.0, 1.0);
        }
      }
    }

    // ── 3. Dispersión Orgánica de Rocas y Elementos Naturales ────────────────
    for (let i = 0; i < 280; i++) {
      const x = -350 + seeded(seedIdx++) * 840;
      const z = -190 + seeded(seedIdx++) * 380;
      const y = this.getTerrainY(x, z);
      if (y < -0.3 || y > 38.0 || !canSpawnAt(x, z, 1.4)) continue;

      const sectorKey = getSectorAt(x, z, y);
      const palette = SECTOR_PALETTES[sectorKey];
      const rockModel = palette.rocks[Math.floor(seeded(seedIdx++) * palette.rocks.length)];
      const height = THREE.MathUtils.lerp(0.55, 1.65, seeded(seedIdx++));
      addInstance(rockModel, height, [x, y, z], seeded(seedIdx++) * Math.PI * 2);
    }

    // ── 4. Macizos Naturales y Bosquecillos de Arbustos 3D (Cero ramas aisladas) ──
    // Se generan 220 macizos orgánicos densos (3 a 5 arbustos contiguos por grupo)
    const SHRUB_CLUSTERS = 220;
    for (let sc = 0; sc < SHRUB_CLUSTERS; sc++) {
      const cx = -340 + seeded(seedIdx++) * 820;
      const cz = -180 + seeded(seedIdx++) * 360;
      const cy = this.getTerrainY(cx, cz);
      if (cy < -0.3 || cy > 35.0 || !canSpawnAt(cx, cz, 1.8)) continue;

      const sectorKey = getSectorAt(cx, cz, cy);
      const palette = SECTOR_PALETTES[sectorKey];
      const count = 3 + Math.floor(seeded(seedIdx++) * 3); // 3 a 5 arbustos por macizo

      for (let k = 0; k < count; k++) {
        const offAngle = seeded(seedIdx++) * Math.PI * 2;
        const offDist = 0.4 + seeded(seedIdx++) * 1.6;
        const bx = cx + Math.cos(offAngle) * offDist;
        const bz = cz + Math.sin(offAngle) * offDist;
        const by = this.getTerrainY(bx, bz);
        if (by < -0.3 || !canSpawnAt(bx, bz, 0.6)) continue;

        const floraModel = palette.understory[Math.floor(seeded(seedIdx++) * palette.understory.length)];
        const height = THREE.MathUtils.lerp(0.70, 1.35, seeded(seedIdx++));
        const rotY = seeded(seedIdx++) * Math.PI * 2;
        addInstance(floraModel, height, [bx, by, bz], rotY);
      }
    }

    // ── 4b. Mechones de Hierba 3D y Flores Silvestres en Lindes del Camino ──
    const grassTuftModel = ASSETS.bushes[3];   // grass-tuft-a40a08.glb
    const wildflowerModel = ASSETS.bushes[4];  // wildflower-68d3a1.glb
    const fernModel = ASSETS.bushes[2];        // fern-plant-1559b8.glb

    if (this.trailPoints && this.trailPoints.length > 6) {
      for (let i = 4; i < this.trailPoints.length - 4; i += 2) {
        const pt = this.trailPoints[i];
        const nextPt = this.trailPoints[i + 1];
        const px = pt.x;
        const pz = (pt.z !== undefined) ? pt.z : pt.y;
        const nx = nextPt.x;
        const nz = (nextPt.z !== undefined) ? nextPt.z : nextPt.y;

        // Omitir en cruces sobre puentes fluviales
        if (Math.hypot(px - (-125), pz - (-20)) < 13 || Math.hypot(px - 80, pz - (-20)) < 13) continue;

        // Omitir dentro de las plazas de las estaciones
        let minDistSt = Infinity;
        for (const m of this.missions) {
          const d = Math.hypot(px - m.x, pz - m.z);
          if (d < minDistSt) minDistSt = d;
        }
        if (minDistSt < 12.0) continue;

        const dx = nx - px;
        const dz = nz - pz;
        const segLen = Math.hypot(dx, dz) || 1;
        const sideX = -dz / segLen;
        const sideZ = dx / segLen;

        for (const side of [-1, 1]) {
          const randVal = seeded(seedIdx++);
          if (randVal > 0.40) { // 60% de probabilidad
            const offsetDist = 3.2 + randVal * 2.0;
            const fx = px + sideX * offsetDist * side + (seeded(seedIdx++) - 0.5) * 0.7;
            const fz = pz + sideZ * offsetDist * side + (seeded(seedIdx++) - 0.5) * 0.7;
            const fy = this.getTerrainY(fx, fz);
            if (fy >= -0.1) {
              const pickFlora = (randVal > 0.82) ? wildflowerModel : ((randVal > 0.68) ? fernModel : grassTuftModel);
              const fHeight = (pickFlora === wildflowerModel) ? THREE.MathUtils.lerp(0.38, 0.54, seeded(seedIdx++)) : THREE.MathUtils.lerp(0.45, 0.75, seeded(seedIdx++));
              const fRot = seeded(seedIdx++) * Math.PI * 2;
              addInstance(pickFlora, fHeight, [fx, fy, fz], fRot);
            }
          }
        }
      }
    }

    // ── 4c. Colonias Naturales de Flores y Mechones en Praderas Abiertas ────
    for (let c = 0; c < 95; c++) {
      const cx = -340 + seeded(seedIdx++) * 820;
      const cz = -180 + seeded(seedIdx++) * 360;
      const cy = this.getTerrainY(cx, cz);
      if (cy < -0.2 || cy > 36.0) continue;
      if (isStationClearing(cx, cz)) continue;

      const clumpCount = 3 + Math.floor(seeded(seedIdx++) * 3);
      for (let k = 0; k < clumpCount; k++) {
        const angle = seeded(seedIdx++) * Math.PI * 2;
        const dist = 0.4 + seeded(seedIdx++) * 2.2;
        const fx = cx + Math.cos(angle) * dist;
        const fz = cz + Math.sin(angle) * dist;
        const fy = this.getTerrainY(fx, fz);
        if (fy >= -0.2) {
          const isFlower = seeded(seedIdx++) > 0.40;
          const model = isFlower ? wildflowerModel : grassTuftModel;
          const h = isFlower ? THREE.MathUtils.lerp(0.35, 0.52, seeded(seedIdx++)) : THREE.MathUtils.lerp(0.44, 0.72, seeded(seedIdx++));
          addInstance(model, h, [fx, fy, fz], seeded(seedIdx++) * Math.PI * 2);
        }
      }
    }

    // ── 5. Fauna Silvestre Itinerante en el Entorno Circundante ──────────────
    // Ubicados en claros naturales y praderas abiertas (CERO colisiones con escenarios ni caminos)
    this.animalSpawns = [
      // ════ Sector 1: Praderas y Valle de Robles (Oeste) ════
      { type: 'deer', pos: [-315, 85], height: 1.25 },     // Ciervo pastando en la pradera oeste
      { type: 'deer', pos: [-290, 105], height: 1.15 },    // Segundo ciervo
      { type: 'horse', pos: [-260, 20], height: 1.45 },    // Caballo salvaje en el prado
      { type: 'horse', pos: [-240, 15], height: 1.35 },    // Segundo caballo
      { type: 'fox', pos: [-210, 105], height: 0.60 },     // Zorro en el linde
      { type: 'deer', pos: [-175, 65], height: 1.20 },     // Ciervo en el claro
      { type: 'fox', pos: [-145, -75], height: 0.55 },     // Zorro explorador

      // ════ Sector 2: Ribera Fluvial y Cuenca del Lago (Centro-Norte) ════
      { type: 'alpaca', pos: [-115, -45], height: 1.10 },  // Alpaca en la ribera
      { type: 'alpaca', pos: [-95, -55], height: 1.05 },   // Segunda alpaca
      { type: 'deer', pos: [-40, -45], height: 1.20 },     // Ciervo bebiendo
      { type: 'deer', pos: [15, -40], height: 1.15 },      // Ciervo en la vega
      { type: 'horse', pos: [65, -35], height: 1.40 },     // Caballo en el pastizal fluvial
      { type: 'horse', pos: [90, -45], height: 1.35 },     // Segundo caballo
      { type: 'crow', pos: [120, -145], height: 0.38 },    // Cuervo sobre rocas del lago
      { type: 'crow', pos: [140, -125], height: 0.38 },    // Segundo cuervo

      // ════ Sector 3: Gran Taiga de Coníferas (Centro-Sur) ════
      { type: 'wolf', pos: [25, 95], height: 1.05 },       // Lobo en claro de pinos
      { type: 'wolf', pos: [60, 115], height: 0.95 },      // Segundo lobo
      { type: 'stag', pos: [100, 50], height: 1.35 },      // Ciervo solemne en la taiga
      { type: 'fox', pos: [150, -75], height: 0.60 },      // Zorro en las colinas
      { type: 'deer', pos: [210, -90], height: 1.20 },     // Ciervo en el bosque
      { type: 'wolf', pos: [180, 85], height: 1.00 },      // Lobo vigía
      { type: 'fox', pos: [250, -50], height: 0.55 },      // Zorro en pradera de pinos
      { type: 'stag', pos: [280, 20], height: 1.30 },      // Ciervo en claro este

      // ════ Sector 4: Tierras Altas de Montaña (Este) ════
      { type: 'stag', pos: [340, 30], height: 1.40 },      // Gran íbice de montaña
      { type: 'stag', pos: [380, -35], height: 1.35 },     // Íbice en cornisa rocosa
      { type: 'wolf', pos: [410, -25], height: 1.05 },     // Lobo de cumbre
      { type: 'alpaca', pos: [440, 25], height: 1.10 },    // Alpaca de altura
      { type: 'wolf', pos: [465, -60], height: 1.00 },     // Lobo en risco
      { type: 'crow', pos: [505, 80], height: 0.38 },      // Cuervo sobre risco del bastión
      { type: 'crow', pos: [525, -30], height: 0.38 }      // Cuervo en cumbre este
    ];

    // ── 6. Bandadas de Aves en Vuelo Panorámico ─────────────────────────────
    this.birdSpawns = [
      { type: 'stork', height: 36, radius: 110, speed: 0.08, phase: 0 },
      { type: 'stork', height: 44, radius: 150, speed: 0.06, phase: 2.1 },
      { type: 'parrot', height: 28, radius: 85, speed: 0.12, phase: 4.2 },
      { type: 'stork', height: 50, radius: 135, speed: 0.07, phase: 1.2 },
      { type: 'parrot', height: 32, radius: 100, speed: 0.11, phase: 3.5 },
      { type: 'stork', height: 40, radius: 120, speed: 0.09, phase: 5.0 }
    ];
  }

  async initInstancedWorld(onProgress = () => {}) {
    // Pre-load all unique models in parallel for ultra-fast startup
    const allPaths = new Set();
    for (let c = 0; c < this.chunkCols; c++) {
      for (let r = 0; r < this.chunkRows; r++) {
        for (const path of this.chunks[c][r].buckets.keys()) {
          allPaths.add(path);
        }
      }
    }
    await Promise.allSettled(Array.from(allPaths).map(p => loadModel(p)));

    let totalBuckets = 0, loaded = 0;
    for (let c = 0; c < this.chunkCols; c++) {
      for (let r = 0; r < this.chunkRows; r++) {
        totalBuckets += this.chunks[c][r].buckets.size;
      }
    }

    for (let c = 0; c < this.chunkCols; c++) {
      for (let r = 0; r < this.chunkRows; r++) {
        const chunk = this.chunks[c][r];
        for (const [path, list] of chunk.buckets.entries()) {
          const instMesh = await createInstancedGroup(path, list);
          if (instMesh) {
            chunk.group.add(instMesh);
          }
          loaded++;
          if (totalBuckets > 0) {
            onProgress(0.85 + (loaded / totalBuckets) * 0.12, `Generando chunks de terreno (${loaded}/${totalBuckets})...`);
          }
        }
        this.scene.add(chunk.group);
      }
    }

    // Spawn Sky Birds (geometria ultra ligera)
    const birdMat = new THREE.MeshStandardMaterial({ color: 0xf0f6fa, roughness: 0.7, metalness: 0.0 });
    for (const b of this.birdSpawns) {
      const birdHolder = new THREE.Group();

      const body = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.75, 4), birdMat);
      body.rotation.x = Math.PI / 2;
      birdHolder.add(body);

      const wingL = new THREE.Group();
      const wingMeshL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.03, 0.26), birdMat);
      wingMeshL.position.x = -0.28;
      wingL.add(wingMeshL);
      birdHolder.add(wingL);

      const wingR = new THREE.Group();
      const wingMeshR = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.03, 0.26), birdMat);
      wingMeshR.position.x = 0.28;
      wingR.add(wingMeshR);
      birdHolder.add(wingR);

      birdHolder.userData = { ...b, wingL, wingR };
      this.scene.add(birdHolder);
      this.birds.push(birdHolder);
    }

    // Cargar fauna silvestre en segundo plano sin bloquear el arranque del mapa
    this.spawnWildlifeBackground();
  }

  async spawnWildlifeBackground() {
    const animalPaths = new Set();
    this.animalSpawns.forEach(s => animalPaths.add(ASSETS.animals[s.type] || ASSETS.animals.deer));
    await Promise.allSettled(Array.from(animalPaths).map(p => loadModel(p)));

    for (const s of this.animalSpawns) {
      const y = this.getTerrainY(s.pos[0], s.pos[1]);
      const path = ASSETS.animals[s.type] || ASSETS.animals.deer;
      const inst = await instantiate(path, s.height, s.height >= 1.1);
      if (!inst) continue;

      inst.position.set(s.pos[0], y, s.pos[1]);
      inst.rotation.y = Math.random() * Math.PI * 2;
      inst.userData.baseY = y;
      inst.userData.baseRotY = inst.rotation.y;
      inst.userData.animPhase = Math.random() * 10;
      inst.visible = false;
      this.scene.add(inst);
      this.roamingAnimals = this.roamingAnimals || [];
      this.roamingAnimals.push(inst);

      if (inst.userData.animations?.length) {
        const animTarget = inst.children[0] || inst;
        const mixer = new THREE.AnimationMixer(animTarget);
        const safeClip = inst.userData.animations.find(a => {
          const name = a.name.toLowerCase();
          return (name.includes('idle') || name.includes('eating') || name.includes('walk')) && !name.includes('death') && !name.includes('attack');
        }) || inst.userData.animations[0];

        if (safeClip && !safeClip.name.toLowerCase().includes('death')) {
          mixer.clipAction(safeClip).play();
          inst.userData.mixer = mixer;
          this.mixers.push(mixer);
        }
      }
    }
  }

  tickStream() {
    // Zero CPU streaming runtime cost: All Chunks are pre-instanced on GPU
  }

  update(dt, elapsed, cameraPos = null, isOverview3D = false) {
    // 1. Station Distance Culling & LOD in Inspection/Walk Mode
    for (let i = 0; i < this.missions.length; i++) {
      const m = this.missions[i];
      if (!m.structGroup) continue;

      if (isOverview3D) {
        if (!m.structGroup.visible) m.structGroup.visible = true;
      } else if (cameraPos) {
        const d = Math.hypot(cameraPos.x - m.x, cameraPos.z - m.z);
        const shouldBeVisible = (d < 360.0);
        if (m.structGroup.visible !== shouldBeVisible) {
          m.structGroup.visible = shouldBeVisible;
        }
      }

      // Update station NPC/prop mixers ONLY when station structure is visible and close (< 75m)
      const stMixers = m.structGroup?.userData?.mixers;
      if (!stMixers || !stMixers.length || !m.structGroup.visible) continue;
      if (!cameraPos || Math.hypot(cameraPos.x - m.x, cameraPos.z - m.z) < 75.0) {
        for (let j = 0; j < stMixers.length; j++) {
          stMixers[j].update(dt);
        }
      }
    }

    // 2. Roaming Animals: Cull visibility & skeletal mixer updates beyond 95m
    const animals = this.roamingAnimals || [];
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i];
      if (cameraPos) {
        const d = Math.hypot(cameraPos.x - a.position.x, cameraPos.z - a.position.z);
        const vis = isOverview3D ? false : (d < 115.0);
        if (a.visible !== vis) a.visible = vis;
        if (!vis || d > 85.0) continue;
      }
      if (a.userData.mixer) {
        a.userData.mixer.update(dt);
      }
      const ph = a.userData.animPhase;
      a.position.y = a.userData.baseY + Math.sin(elapsed * 1.8 + ph) * 0.022;
      a.rotation.y = a.userData.baseRotY + Math.sin(elapsed * 0.5 + ph) * 0.08;
    }

    // 3. Sky Birds
    for (const b of this.birds) {
      const u = b.userData;
      const angle = elapsed * u.speed + u.phase;
      b.position.set(Math.cos(angle) * u.radius, u.height + Math.sin(elapsed * 0.8 + u.phase) * 1.5, Math.sin(angle) * u.radius);
      b.rotation.y = -angle - Math.PI / 2;
      b.rotation.z = -0.15;
      if (u.wingL && u.wingR) {
        const flap = Math.sin(elapsed * 9.0 + u.phase) * 0.45;
        u.wingL.rotation.z = flap;
        u.wingR.rotation.z = -flap;
      }
    }

    // 4. Minecraft-Style Spatial Chunk & Station Culling
    this.cullFrame = (this.cullFrame || 0) + 1;
    if (cameraPos && (this.cullFrame % 4 === 0 || isOverview3D !== this._lastOverview)) {
      this._lastOverview = isOverview3D;
      const chunkMaxDist = isOverview3D ? 2400.0 : (cameraPos.y > 42 ? 320.0 : 185.0);
      const stationMaxDist = isOverview3D ? 2400.0 : (cameraPos.y > 42 ? 340.0 : 210.0);

      for (let c = 0; c < this.chunkCols; c++) {
        for (let r = 0; r < this.chunkRows; r++) {
          const chunk = this.chunks[c][r];
          const dist = Math.hypot(cameraPos.x - chunk.cx, cameraPos.z - chunk.cz);
          const nextVis = dist < chunkMaxDist;
          if (chunk.group.visible !== nextVis) {
            chunk.group.visible = nextVis;
          }
        }
      }

      for (let i = 0; i < this.missions.length; i++) {
        const m = this.missions[i];
        if (!m.structGroup) continue;
        const dist = Math.hypot(cameraPos.x - m.x, cameraPos.z - m.z);
        const nextVis = dist < stationMaxDist;
        if (m.structGroup.visible !== nextVis) {
          m.structGroup.visible = nextVis;
        }
      }
    }
  }
}

// ── Install World & Checkpoints ──────────────────────────────────────────────

export async function installRealisticWorld({ scene, missions, getTerrainY, trailPoints = [], onProgress = () => {} }) {
  onProgress(0.50, 'Construyendo el reino...');

  // Build all 9 checkpoint structures in parallel for maximum speed
  const structurePromises = missions.map(async (q, i) => {
    // La estación 00 está fusionada con la 01 (Punto de Partida único): no se construye una segunda estructura
    if (q.hidden) return null;
    try {
      const struct = await buildCheckpointStructure(q, getTerrainY);
      // Group at y=0 — every child already has its own correct world Y from getTerrainY
      struct.position.set(q.x, 0, q.z);
      struct.userData = { ...struct.userData, mission: q, phase: Math.random() * 6 };
      scene.add(struct);
      q.structGroup = struct;
      onProgress(0.50 + ((i + 1) / missions.length) * 0.35, `Cargando estación: ${q.name}`);
      return struct;
    } catch (e) {
      console.warn('Error cargando estructura para estación:', q.name, e);
      return null;
    }
  });

  const structures = await Promise.allSettled(structurePromises);
  const streamer = new ProgressiveWorldStreamer(scene, missions, getTerrainY, trailPoints);
  structures.forEach(res => {
    if (res.status === 'fulfilled' && res.value?.userData?.mixers) {
      streamer.mixers.push(...res.value.userData.mixers);
    }
  });
  await Promise.all([
    streamer.initInstancedWorld(onProgress),
    loadCharacterModel()
  ]);

  onProgress(1.0, '¡Megamundo 3D colosal y naturaleza exuberante listos!');
  return streamer;
}

// ── Humanoid Adventurer Character with Realistic Proportions (1.85m height) ───

// ── 8 Clases de Aventureros 3D (Librería Maestra Polyfork) ──────────────────
export const AVATAR_PRESETS = [
  {
    id: 'paladin',
    name: 'Caballero Real',
    modelKey: 'knight',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
    role: 'Honor y Protección',
    desc: 'Héroe acorazado de la orden real con armadura de placas.',
    primaryColor: '#cc092f'
  },
  {
    id: 'valkyrie',
    name: 'Cazadora de Dragones',
    modelKey: 'barbarian',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
    role: 'Fuerza y Coraje',
    desc: 'Guerrera de élite forjada para liderar las grandes batallas.',
    primaryColor: '#e67e22'
  },
  {
    id: 'mage',
    name: 'Sabio Arcano',
    modelKey: 'mage',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72Z"/></svg>`,
    role: 'Sabiduría y Magia',
    desc: 'Custodio de los pergaminos antiguos y el saber del reino.',
    primaryColor: '#8b5cf6'
  },
  {
    id: 'ranger',
    name: 'Guardabosques',
    modelKey: 'rogue',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>`,
    role: 'Agilidad y Campo',
    desc: 'Rastreador experto de los senderos, bosques y riberas.',
    primaryColor: '#10b981'
  },
  {
    id: 'warden',
    name: 'Centinela de la Guardia',
    modelKey: 'guard',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L4 5v6.09c0 5.05 3.41 9.76 8 10.91 4.59-1.15 8-5.86 8-10.91V5l-8-3z"/><path d="M12 8v8"/><path d="M8 12h8"/></svg>`,
    role: 'Orden y Vigilancia',
    desc: 'Vigía leal que resguarda las plazas y portales de la aldea.',
    primaryColor: '#3b82f6'
  },
  {
    id: 'merchant',
    name: 'Mercader del Reino',
    modelKey: 'merchant',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>`,
    role: 'Estrategia y Valor',
    desc: 'Especialista en alianzas, intercambios y prosperidad.',
    primaryColor: '#eab308'
  },
  {
    id: 'artisan',
    name: 'Maestro Artesano',
    modelKey: 'tradesman',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`,
    role: 'Ingenio y Oficio',
    desc: 'Artífice de las herramientas, forjas y talleres del reino.',
    primaryColor: '#d97706'
  },
  {
    id: 'mountaineer',
    name: 'Explorador de Cumbres',
    modelKey: 'mountaineer',
    hideMeshes: [],
    idleClip: 'Idle',
    iconSvg: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 3 4 8 5-5 5 15H2L8 3z"/></svg>`,
    role: 'Resiliencia y Meta',
    desc: 'Conquistador de las tierras altas y las cimas del bastión.',
    primaryColor: '#06b6d4'
  }
];

const LEGACY_AVATAR_MAP = {
  warrior: 'valkyrie',
  herald: 'paladin',
  tinkerer: 'artisan',
  alchemist: 'mage',
  rogue: 'ranger'
};

// ── Animated 3D Character Builder (Polyfork Rigged Characters) ───────────────

export function createHeroModel(avatarId = 'paladin', playerColorHex = '#cc092f', options = {}) {
  const mappedId = LEGACY_AVATAR_MAP[avatarId] || avatarId || 'paladin';
  const preset = AVATAR_PRESETS.find(p => p.id === mappedId) || AVATAR_PRESETS[0];
  const normId = preset.id;
  const targetHeight = options.targetHeight || 1.25;
  const initialAnim = options.initialAnim || 'idle';

  const group = new THREE.Group();
  group.name = `HeroModel_${normId}`;

  group.userData = {
    avatarId: normId,
    preset,
    mixer: null,
    actions: {},
    currentAnim: initialAnim,
    isSitting: options.isSitting || false,
    playAnimation(animName = 'idle') {
      const targetKey = this.actions[animName] ? animName : 'idle';
      if (this.currentAnim === targetKey && this.actions[targetKey]?.isRunning()) return;
      const prev = this.actions[this.currentAnim];
      const next = this.actions[targetKey];
      if (!next) return;
      next.reset();
      next.setEffectiveTimeScale(1);
      next.setEffectiveWeight(1);
      next.play();
      if (prev && prev !== next) {
        prev.crossFadeTo(next, 0.22, true);
      }
      this.currentAnim = targetKey;
    },
    playAnim(animName = 'idle') {
      this.playAnimation(animName);
    },
    update(dt = 0.016) {
      if (this.mixer) {
        if (this.isSitting) {
          this.mixer.update(0);
          if (typeof this.applySittingPose === 'function') {
            this.applySittingPose();
          }
        } else {
          const safeDt = Math.min(Math.max(dt, 0), 0.08);
          this.mixer.update(safeDt);
        }
      }
    }
  };

  function attachCharacterRig() {
    const gltf = cachedPolyforkChars.get(preset.modelKey) || cachedPolyforkChars.values().next().value;
    if (!gltf || !gltf.scene) return;

    const rig = cloneSkeleton(gltf.scene);
    const hideSet = new Set(preset.hideMeshes || []);

    rig.traverse(child => {
      if (hideSet.has(child.name)) {
        child.visible = false;
        return;
      }
      if (child.isMesh || child.isSkinnedMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
        child.frustumCulled = false;
        if (child.material) {
          child.material = child.material.clone();
          if (child.geometry?.attributes?.color) {
            child.material.vertexColors = true;
          }
          if (child.material.map) {
            child.material.map.colorSpace = THREE.SRGBColorSpace;
          }
          child.material.roughness = 0.82;
          child.material.metalness = 0.04;
          child.material.needsUpdate = true;
        }
      }
    });

    // Normalize scale using Polyfork character's human crown height (~1.72m) & align feet to y = 0
    const charNode = rig.getObjectByName('character') || rig.children[0] || rig;
    const rawH = Number(charNode?.userData?.height) || 1.74;
    const scale = targetHeight / Math.max(0.1, rawH);
    rig.scale.setScalar(scale);
    rig.position.set(0, 0, 0);

    group.add(rig);

    const mixer = new THREE.AnimationMixer(rig);
    const clips = gltf.animations || [];
    const findClip = (...names) => {
      for (const n of names) {
        const found = clips.find(c => c.name === n || c.name.toLowerCase() === n.toLowerCase());
        if (found) return found;
      }
      return clips.find(c => c.name.toLowerCase().includes('idle')) || clips[0] || null;
    };

    const actions = {};
    const clipMap = {
      idle: findClip(preset.idleClip || 'Idle', 'Idle', 'Unarmed_Idle'),
      walk: findClip('Walk', 'Walking_A', 'Run', 'Running_A'),
      run: findClip('Run', 'Walk', 'Running_A', 'Walking_A'),
      jump: findClip('Run', 'Walk', 'Idle')
    };
    Object.entries(clipMap).forEach(([key, clip]) => {
      if (clip) actions[key] = mixer.clipAction(clip);
    });

    group.userData.mixer = mixer;
    group.userData.actions = actions;
    group.userData.rig = rig;

    group.userData.applySittingPose = function() {
      const hips = rig.getObjectByName('Hips');
      const leftUpLeg = rig.getObjectByName('LeftUpLeg');
      const rightUpLeg = rig.getObjectByName('RightUpLeg');
      const leftLeg = rig.getObjectByName('LeftLeg');
      const rightLeg = rig.getObjectByName('RightLeg');
      const spine = rig.getObjectByName('Spine');
      const leftArm = rig.getObjectByName('LeftArm');
      const rightArm = rig.getObjectByName('RightArm');
      const leftForeArm = rig.getObjectByName('LeftForeArm');
      const rightForeArm = rig.getObjectByName('RightForeArm');

      if (hips) hips.position.y = 0.38;
      if (leftUpLeg) {
        leftUpLeg.rotation.x = -Math.PI * 0.48;
        leftUpLeg.rotation.z = 0.08;
      }
      if (rightUpLeg) {
        rightUpLeg.rotation.x = -Math.PI * 0.48;
        rightUpLeg.rotation.z = -0.08;
      }
      if (leftLeg) leftLeg.rotation.x = Math.PI * 0.46;
      if (rightLeg) rightLeg.rotation.x = Math.PI * 0.46;
      if (spine) spine.rotation.x = 0.06;
      if (leftArm) {
        leftArm.rotation.x = -0.32;
        leftArm.rotation.z = 0.12;
      }
      if (rightArm) {
        rightArm.rotation.x = -0.32;
        rightArm.rotation.z = -0.12;
      }
      if (leftForeArm) leftForeArm.rotation.x = -0.42;
      if (rightForeArm) rightForeArm.rotation.x = -0.42;
    };

    if (group.userData.isSitting) {
      group.userData.applySittingPose();
    }

    const startKey = actions[group.userData.currentAnim] ? group.userData.currentAnim : 'idle';
    if (actions[startKey]) {
      actions[startKey].reset().play();
      group.userData.currentAnim = startKey;
    }
  }

  if (cachedPolyforkChars.size > 0) {
    attachCharacterRig();
  } else {
    loadCharacterModel().then(() => attachCharacterRig());
  }

  return group;
}

// ── In-Map Humanoid Character with 3/4 Conversational Placement (No Base Ring) ─

export function createHumanoidCharacter(player, index, mission, getTerrainY, targetMission = null, startMission = null) {
  const root = new THREE.Group();
  root.name = `Player_${player.name}`;

  const target = targetMission || mission;
  const targetId = Number(target.id);
  const isStationSitting = false;
  const isPodiumChamp = (targetId === 18 || target.type === 'castle') && typeof player.podiumRank === 'number' && player.podiumRank < 3;

  // 1. Animated 3D Polyfork Character directly on terrain (no base ring, no floating elements)
  const heroModel = createHeroModel(player.avatarId || 'paladin', player.color || '#cc092f', {
    targetHeight: 1.32,
    initialAnim: isPodiumChamp ? 'jump' : 'idle',
    isSitting: isStationSitting
  });
  heroModel.position.y = 0;
  root.add(heroModel);

  // 2. Station Courtyard Slot Placement (Flat, organic conversational arc on terrain; podium at Bastion)
  function calcStationSlot(m, idx) {
    const totalInGroup = Math.max(1, (player.totalInStation || 4));
    const mId = Number(m.id);
    const isCastle = mId === 18 || m.type === 'castle';
    const yaw = stationYaw(m);

    // Podio de campeones del Portal de la Victoria (sobre los estrados de la estacion 18)
    if (isCastle && typeof player.podiumRank === 'number' && player.podiumRank < 3) {
      const ps = PODIUM_SLOTS[player.podiumRank];
      const w = stationLocalToWorld(m, ps.ox, ps.oz);
      return { pos: new THREE.Vector3(w.x, getTerrainY(w.x, w.z) + ps.oy, w.z), rotY: ps.rotY + yaw };
    }

    const effectiveIdx = (isCastle && typeof player.podiumRank === 'number' && player.podiumRank >= 3) ? (player.podiumRank - 3) : idx;
    const effectiveTotal = (isCastle && totalInGroup > 3) ? (totalInGroup - 3) : totalInGroup;

    const maxPerRow = 5;
    const row = Math.floor(effectiveIdx / maxPerRow);
    const col = effectiveIdx % maxPerRow;
    const inThisRow = row === 0 ? Math.min(effectiveTotal, maxPerRow) : Math.max(1, effectiveTotal - maxPerRow);
    const spacingX = isCastle ? 1.45 : 1.15;
    const offsetX = (col - (inThisRow - 1) / 2) * spacingX;
    const offsetZ = (isCastle ? 3.2 : 1.8) + row * 1.1;

    const w = stationLocalToWorld(m, offsetX, offsetZ);
    // Angulo tres cuartos hacia la camara
    const rotY = (offsetX >= 0 ? -0.38 : 0.38) + yaw;
    return { pos: new THREE.Vector3(w.x, getTerrainY(w.x, w.z), w.z), rotY };
  }

  const slot = calcStationSlot(target, index);

  root.position.copy(slot.pos);
  root.rotation.y = slot.rotY;

  root.userData = {
    player,
    phase: Math.random() * 6,
    heroModel,
    runeRing: null,
    gem: null,
    endPos: slot.pos.clone(),
    endRot: slot.rotY,
    walkProgress: 1
  };

  return root;
}
