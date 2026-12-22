/* Calverk Mesh Check — Pure Client-Side GLB/glTF Geometric Preflight Engine
 * Local heuristic screening of static triangle assemblies.
 *
 * Works in:
 *   - Browser main thread (window.CalverkMeshEngine)
 *   - Browser Worker (HTTP, with Blob fallback for uncompressed file://)
 *   - Node.js (CommonJS module.exports)
 */
(function (root, engineFactory) {
  const api = engineFactory(engineFactory);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CalverkMeshEngine = api;
  }
  if (typeof self !== 'undefined' && typeof window === 'undefined' && typeof self.postMessage === 'function') {
    self.onmessage = async function (ev) {
      const msg = ev.data || {};
      try {
        const result = await api.inspectForPreview(msg.buffer, msg.filename, msg.options, parsed => {
          importScripts('draco/adapter.js');
          return unpackDraco(parsed, Object.assign({}, api.DEFAULT_BUDGET, msg.options), loadBundledDecoder);
        });
        result.executionMode = 'web_worker';
        self.postMessage({ id: msg.id, ok: true, result }, result.preview ? [result.preview] : []);
      } catch (err) {
        self.postMessage({
          id: msg.id,
          ok: false,
          error: err && err.message ? err.message : String(err),
          code: err && err.code ? err.code : 'PARSE_ERROR',
        });
      }
    };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function engineFactory(selfFactory) {
  'use strict';

  const CONTACT_EPS = 3e-6;       // 0.003 mm surface band
  const SUPPORT_TOL_M = 0.002;    // 2.0 mm support/ground contact tolerance
  const EPS = 1e-9;
  const DEFAULT_BUDGET = {
    maxFileBytes: 100 * 1024 * 1024, // 100 MB pre-decode guard
    maxDecodeTris: 500000,           // 500k triangles pre-decode guard
    maxFullTris: 150000,             // 150k triangles full BVH assembly guard
    maxTriPairTests: 600000,         // triangle and point-query guard
    maxTimeMs: 9000,                 // engine compute time guard
    workerTimeoutMs: 15000,          // worker hard wall-clock guard
    highPolyPartTris: 50000,
  };

  // Safe required extensions that do not alter static base-pose triangle positions
  const ALLOWED_REQUIRED_EXTENSIONS = new Set([
    'KHR_draco_mesh_compression',
    'KHR_materials_unlit',
    'KHR_materials_pbrSpecularGlossiness',
    'KHR_materials_ior',
    'KHR_materials_specular',
    'KHR_materials_clearcoat',
    'KHR_materials_sheen',
    'KHR_materials_transmission',
    'KHR_materials_emissive_strength',
    'KHR_texture_transform',
  ]);

  const CLI_NOTE = 'The separate CLI checks topology and declared assembly rules (--assembly-spec) on uncompressed static GLB only.';

  function makeError(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }

  /* ------------------------------------------------------------------ */
  /* 1. Matrix & Vector Helpers (Float64 precision)                     */
  /* ------------------------------------------------------------------ */

  function mat4Identity() {
    return new Float64Array([1, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1]);
  }

  function mat4Mul(a, b) {
    const out = new Float64Array(16);
    for (let col = 0; col < 4; col++) {
      const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
      out[col * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }

  function mat4FromNode(node) {
    if (Array.isArray(node.matrix) && node.matrix.length === 16) {
      return Float64Array.from(node.matrix);
    }
    const t = node.translation || [0, 0, 0];
    const r = node.rotation || [0, 0, 0, 1];
    const s = node.scale || [1, 1, 1];
    const x = r[0], y = r[1], z = r[2], w = r[3];
    const x2 = x + x, y2 = y + y, z2 = z + z;
    const xx = x * x2, xy = x * y2, xz = x * z2;
    const yy = y * y2, yz = y * z2, zz = z * z2;
    const wx = w * x2, wy = w * y2, wz = w * z2;
    const sx = s[0], sy = s[1], sz = s[2];
    return new Float64Array([
      (1 - (yy + zz)) * sx, (xy + wz) * sx,       (xz - wy) * sx,       0,
      (xy - wz) * sy,       (1 - (xx + zz)) * sy, (yz + wx) * sy,       0,
      (xz + wy) * sz,       (yz - wx) * sz,       (1 - (xx + yy)) * sz, 0,
      t[0],                 t[1],                 t[2],                 1,
    ]);
  }

  function mat4Det3(m) {
    const a00 = m[0], a01 = m[4], a02 = m[8];
    const a10 = m[1], a11 = m[5], a12 = m[9];
    const a20 = m[2], a21 = m[6], a22 = m[10];
    return (
      a00 * (a11 * a22 - a12 * a21) -
      a01 * (a10 * a22 - a12 * a20) +
      a02 * (a10 * a21 - a11 * a20)
    );
  }

  function decodeBase64ToUint8(b64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  /* ------------------------------------------------------------------ */
  /* 2. Pure JS glTF 2.0 / GLB Parser + Pre-Decode Security & Budgets   */
  /* ------------------------------------------------------------------ */

  function parseGltfContainer(arrayBuffer, filename, budget) {
    if (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer)) {
      throw makeError('INVALID_INPUT', 'Expected binary ArrayBuffer.');
    }
    const bytes = arrayBuffer instanceof ArrayBuffer
      ? new Uint8Array(arrayBuffer)
      : new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);

    if (bytes.byteLength < 12) {
      throw makeError('CORRUPT_FILE', 'File is too small to be a valid GLB or glTF asset.');
    }
    if (bytes.byteLength > budget.maxFileBytes) {
      const mb = (bytes.byteLength / (1024 * 1024)).toFixed(1);
      const limitMb = (budget.maxFileBytes / (1024 * 1024)).toFixed(0);
      throw makeError(
        'FILE_TOO_LARGE',
        `File size (${mb} MB) exceeds the ${limitMb} MB browser preflight safety cap. ${CLI_NOTE}`
      );
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const magic = view.getUint32(0, true);
    let doc = null;
    let binChunk = null;
    let format = 'glb';

    if (magic === 0x46546c67) {
      const version = view.getUint32(4, true);
      const totalLength = view.getUint32(8, true);
      if (version !== 2) {
        throw makeError('UNSUPPORTED_VERSION', `Unsupported glTF version ${version}. Only glTF 2.0 is supported.`);
      }
      if (totalLength > bytes.byteLength || totalLength < 20) {
        throw makeError('CORRUPT_GLB', `GLB header declares ${totalLength} bytes, but buffer has ${bytes.byteLength} bytes.`);
      }
      let offset = 12;
      while (offset + 8 <= totalLength) {
        const chunkLen = view.getUint32(offset, true);
        const chunkType = view.getUint32(offset + 4, true);
        offset += 8;
        if (offset + chunkLen > totalLength) {
          throw makeError('CORRUPT_GLB', 'GLB chunk extends beyond declared file length.');
        }
        if (chunkType === 0x4e4f534a && !doc) {
          const jsonStr = decodeUtf8(bytes.subarray(offset, offset + chunkLen));
          try {
            doc = JSON.parse(jsonStr);
          } catch (e) {
            throw makeError('CORRUPT_JSON', 'GLB JSON chunk is not valid JSON.');
          }
        } else if (chunkType === 0x004e4942 && !binChunk) {
          binChunk = bytes.subarray(offset, offset + chunkLen);
        }
        offset += chunkLen;
      }
      if (!doc) {
        throw makeError('CORRUPT_GLB', 'GLB file is missing its JSON chunk.');
      }
    } else {
      format = 'gltf';
      const trimmedHead = decodeUtf8(bytes.subarray(0, Math.min(64, bytes.byteLength))).trimStart();
      if (!trimmedHead.startsWith('{')) {
        throw makeError(
          'INVALID_FORMAT',
          'Please drop a .glb or self-contained .gltf file.'
        );
      }
      try {
        doc = JSON.parse(decodeUtf8(bytes));
      } catch (e) {
        throw makeError('CORRUPT_JSON', `"${filename}" could not be parsed as valid glTF JSON.`);
      }
      if (!doc || !doc.asset || !String(doc.asset.version || '').startsWith('2.')) {
        throw makeError('INVALID_GLTF', 'JSON file is not a valid glTF 2.0 document (missing asset.version 2.x).');
      }
    }

    // The extension flag alone is insufficient evidence of compressed data.
    const reqExts = Array.isArray(doc.extensionsRequired) ? doc.extensionsRequired : [];
    const usedExts = Array.isArray(doc.extensionsUsed) ? doc.extensionsUsed : [];
    const draco = 'KHR_draco_mesh_compression';
    const compressed = (doc.meshes || []).some(mesh => mesh?.primitives?.some(p => p?.extensions?.[draco]));
    if (!compressed && (reqExts.includes(draco) || usedExts.includes(draco))) {
      throw makeError('INVALID_DRACO', 'Draco is declared but no compressed primitive was found.');
    }

    // Reject ANY unsupported required extension (no silent pass on unknown extensions)
    const unsupportedExts = reqExts.filter((ext) => !ALLOWED_REQUIRED_EXTENSIONS.has(ext));
    if (unsupportedExts.length > 0) {
      throw makeError(
        'UNSUPPORTED_EXTENSION',
        `Unsupported required glTF extension(s): ${unsupportedExts.join(', ')}. Re-export standard static glTF 2.0 .glb without these extensions.`
      );
    }

    // Also reject GPU instancing / geometry-altering extensions even when listed only in extensionsUsed or node.extensions
    const GEOMETRY_BLOCKED_EXTENSIONS = new Set([
      'EXT_mesh_gpu_instancing',
      'EXT_meshopt_compression',
    ]);
    const blockedUsed = usedExts.filter((ext) => GEOMETRY_BLOCKED_EXTENSIONS.has(ext));
    for (const nd of doc.nodes || []) {
      if (nd && nd.extensions) {
        for (const ext of Object.keys(nd.extensions)) {
          if (GEOMETRY_BLOCKED_EXTENSIONS.has(ext) && !blockedUsed.includes(ext)) {
            blockedUsed.push(ext);
          }
        }
      }
    }
    if (blockedUsed.length > 0) {
      throw makeError(
        'UNSUPPORTED_EXTENSION',
        `Unsupported geometry/instancing extension(s): ${blockedUsed.join(', ')}. Offline browser preflight inspects static non-instanced base meshes only.`
      );
    }

    // Inspect external image URIs (never fetch; record for privacy/offline notice)
    const externalImageUris = [];
    for (const img of doc.images || []) {
      if (img && typeof img.uri === 'string' && img.uri.trim() && !img.uri.trim().startsWith('data:')) {
        externalImageUris.push(img.uri.trim());
      }
    }

    // Resolve buffers (external buffers rejected explicitly)
    const buffers = (doc.buffers || []).map((bufDef, idx) => {
      if (!bufDef.uri) {
        if (idx === 0 && binChunk) return binChunk;
        throw makeError('MISSING_BUFFER', `Buffer ${idx} has no URI and no embedded BIN chunk.`);
      }
      if (bufDef.uri.startsWith('data:')) {
        const comma = bufDef.uri.indexOf(',');
        if (comma < 0) throw makeError('CORRUPT_BUFFER', `Malformed data URI in buffer ${idx}.`);
        return decodeBase64ToUint8(bufDef.uri.slice(comma + 1));
      }
      throw makeError(
        'EXTERNAL_BUFFER',
        `External buffer "${bufDef.uri}" cannot be loaded in offline single-file mode. Export a self-contained .glb file.`
      );
    });

    // Pre-decode triangle budget count from JSON accessors before expanding typed arrays
    const declaredStats = estimateDeclaredSceneStats(doc);

    return { doc, buffers, format, compressed, byteLength: bytes.byteLength, externalImageUris, declaredStats };
  }

  // A scene must be a forest. With no scene list, infer roots from parentage
  // and also reject cycles in components that have no root.
  function sceneTraversal(doc, nodes, meshes) {
    const visited = new Set();
    const infer = doc.scenes === undefined && doc.scene === undefined;
    let roots;
    if (infer) {
      const children = new Set();
      for (const node of nodes) {
        if (node?.children !== undefined && !Array.isArray(node.children)) {
          throw makeError('CORRUPT_SCENE', 'Invalid child list.');
        }
        for (const index of node?.children || []) children.add(index);
      }
      roots = nodes.map((_, i) => i).filter(i => !children.has(i));
    } else {
      const index = doc.scene === undefined ? 0 : doc.scene;
      const scene = doc.scenes?.[index];
      if (!Number.isInteger(index) || !scene || (scene.nodes !== undefined && !Array.isArray(scene.nodes))) {
        throw makeError('CORRUPT_SCENE', 'Invalid scene or root list.');
      }
      roots = scene.nodes || [];
    }
    function enter(index) {
      const node = nodes[index];
      if (!Number.isInteger(index) || !node || typeof node !== 'object') {
        throw makeError('CORRUPT_SCENE', `Invalid node index ${index}.`);
      }
      if (visited.has(index)) throw makeError('CORRUPT_SCENE', `Repeated node ${index}.`);
      visited.add(index);
      if (node.children !== undefined && !Array.isArray(node.children)) {
        throw makeError('CORRUPT_SCENE', `Invalid children on node ${index}.`);
      }
      if (node.mesh !== undefined) {
        const mesh = meshes[node.mesh];
        if (!Number.isInteger(node.mesh) || !Array.isArray(mesh?.primitives) || !mesh.primitives.length) {
          throw makeError('CORRUPT_SCENE', `Invalid mesh index or empty mesh on node ${index}.`);
        }
      }
      return node;
    }
    function finish() {
      if (infer && visited.size !== nodes.length) throw makeError('CORRUPT_SCENE', 'Rootless node cycle.');
    }
    return { roots, enter, finish };
  }

  function isDeformed(node, mesh) {
    return node.skin !== undefined || node.weights !== undefined || mesh.weights !== undefined ||
      mesh.primitives.some(prim => prim.targets?.length);
  }

  function estimateDeclaredSceneStats(doc) {
    const nodes = doc.nodes || [];
    const meshes = doc.meshes || [];
    const accessors = doc.accessors || [];
    const { roots, enter, finish } = sceneTraversal(doc, nodes, meshes);

    let declaredTris = 0;
    let declaredMeshNodes = 0;
    let declaredVerts = 0;
    let hasSkins = false;
    let hasMorphTargets = false;
    let unsupportedPrimCount = 0;

    function visit(nodeIdx, depth) {
      if (depth > 256) throw makeError('CORRUPT_SCENE', 'Node hierarchy depth exceeds 256 (possible cycle).');
      const node = enter(nodeIdx);
      if (node.skin !== undefined) hasSkins = true;
      if (node.weights !== undefined || meshes[node.mesh]?.weights !== undefined) hasMorphTargets = true;
      if (typeof node.mesh === 'number') {
        const mesh = meshes[node.mesh];
        if (mesh && Array.isArray(mesh.primitives) && mesh.primitives.length > 0) {
          declaredMeshNodes++;
          for (const prim of mesh.primitives) {
            if (Array.isArray(prim.targets) && prim.targets.length > 0) hasMorphTargets = true;
            const mode = prim.mode === undefined ? 4 : prim.mode;
            if (mode !== 4 && mode !== 5 && mode !== 6) {
              unsupportedPrimCount++;
              continue;
            }
            const posAcc = prim.attributes && typeof prim.attributes.POSITION === 'number'
              ? accessors[prim.attributes.POSITION]
              : null;
            if (!posAcc) continue;
            declaredVerts += posAcc.count || 0;
            const count = typeof prim.indices === 'number' && accessors[prim.indices]
              ? accessors[prim.indices].count || 0
              : posAcc.count || 0;
            if (mode === 4) declaredTris += Math.floor(count / 3);
            else if (count >= 3) declaredTris += count - 2;
          }
        }
      }
      if (Array.isArray(node.children)) {
        for (const c of node.children) visit(c, depth + 1);
      }
    }

    for (const r of roots) visit(r, 0);
    finish();
    return {
      declaredTris,
      declaredMeshNodes,
      declaredVerts,
      hasSkins,
      hasMorphTargets,
      hasAnimations: Array.isArray(doc.animations) && doc.animations.length > 0,
      unsupportedPrimCount,
    };
  }

  const COMPONENT_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
  const TYPE_COUNTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

  function readAccessor(doc, buffers, accessorIdx) {
    const acc = doc.accessors && doc.accessors[accessorIdx];
    if (!acc) throw makeError('CORRUPT_ACCESSOR', `Missing accessor ${accessorIdx}.`);
    if (acc.sparse) {
      throw makeError('UNSUPPORTED_SPARSE', `Sparse accessor ${accessorIdx} is not supported in browser preflight.`);
    }
    const bv = doc.bufferViews && doc.bufferViews[acc.bufferView];
    if (!bv) throw makeError('CORRUPT_BUFFERVIEW', `Missing bufferView ${acc.bufferView}.`);
    const buf = buffers[bv.buffer];
    if (!buf) throw makeError('CORRUPT_BUFFER', `Missing buffer ${bv.buffer}.`);

    const compType = acc.componentType;
    const compSize = COMPONENT_BYTES[compType];
    const numComp = TYPE_COUNTS[acc.type];
    if (!compSize || !numComp) {
      throw makeError('UNSUPPORTED_ACCESSOR', `Unsupported accessor type ${acc.type} / ${compType}.`);
    }

    const baseOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const stride = bv.byteStride || (compSize * numComp);
    const count = acc.count || 0;
    const neededEnd = count === 0 ? baseOffset : baseOffset + (count - 1) * stride + compSize * numComp;
    if (neededEnd > buf.byteLength) {
      throw makeError('CORRUPT_ACCESSOR', `Accessor ${accessorIdx} reads past end of buffer.`);
    }

    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const out = new Float64Array(count * numComp);
    for (let i = 0; i < count; i++) {
      const rowOff = baseOffset + i * stride;
      for (let c = 0; c < numComp; c++) {
        const p = rowOff + c * compSize;
        let v = 0;
        switch (compType) {
          case 5120: v = dv.getInt8(p); break;
          case 5121: v = dv.getUint8(p); break;
          case 5122: v = dv.getInt16(p, true); break;
          case 5123: v = dv.getUint16(p, true); break;
          case 5125: v = dv.getUint32(p, true); break;
          case 5126: v = dv.getFloat32(p, true); break;
        }
        if (acc.normalized) {
          if (compType === 5120) v = Math.max(v / 127, -1);
          else if (compType === 5121) v = v / 255;
          else if (compType === 5122) v = Math.max(v / 32767, -1);
          else if (compType === 5123) v = v / 65535;
        }
        out[i * numComp + c] = v;
      }
    }
    return { data: out, count, numComp };
  }

  function extractSceneParts(parsed) {
    const { doc, buffers } = parsed;
    const nodes = doc.nodes || [];
    const meshes = doc.meshes || [];
    const { roots, enter, finish } = sceneTraversal(doc, nodes, meshes);

    const parts = [];
    const emptyNodes = [];
    const unsupportedPrimitives = [];
    const nameCounts = new Map();

    function uniqueName(rawName, nodeIdx) {
      const base = (typeof rawName === 'string' && rawName.trim()) ? rawName.trim() : `node_${nodeIdx}`;
      const seen = nameCounts.get(base) || 0;
      nameCounts.set(base, seen + 1);
      return seen === 0 ? base : `${base} [#${seen + 1}]`;
    }

    const joints = new Set();
    for (const skin of doc.skins || []) {
      joints.add(skin.skeleton);
      for (const joint of skin.joints || []) joints.add(joint);
    }

    function walk(nodeIdx, parentWorld) {
      const node = enter(nodeIdx);
      const local = mat4FromNode(node);
      const world = mat4Mul(parentWorld, local);
      let hasMeshInSubtree = joints.has(nodeIdx);

      if (typeof node.mesh === 'number') {
        const mesh = meshes[node.mesh];
        if (mesh && Array.isArray(mesh.primitives) && mesh.primitives.length > 0) {
          hasMeshInSubtree = true;
          const det = mat4Det3(world);
          const displayName = uniqueName(node.name || mesh.name, nodeIdx);
          const rawName = (node.name && node.name.trim()) || (mesh.name && mesh.name.trim()) || `node_${nodeIdx}`;

          const triCoords = [];
          let vertexCount = 0;
          let nanInfCount = 0;
          const matSet = new Set();

          for (let pIdx = 0; pIdx < mesh.primitives.length; pIdx++) {
            const prim = mesh.primitives[pIdx];
            const mode = prim.mode === undefined ? 4 : prim.mode;
            if (mode !== 4 && mode !== 5 && mode !== 6) {
              unsupportedPrimitives.push({ part: displayName, nodeIndex: nodeIdx, primitive: pIdx, mode });
              continue;
            }
            if (!prim.attributes || typeof prim.attributes.POSITION !== 'number') {
              unsupportedPrimitives.push({ part: displayName, nodeIndex: nodeIdx, primitive: pIdx, mode: 'missing_POSITION' });
              continue;
            }
            const posAcc = readAccessor(doc, buffers, prim.attributes.POSITION);
            vertexCount += posAcc.count;
            if (typeof prim.material === 'number') matSet.add(prim.material);

            const worldVerts = new Float64Array(posAcc.count * 3);
            const m0 = world[0], m1 = world[1], m2 = world[2];
            const m4 = world[4], m5 = world[5], m6 = world[6];
            const m8 = world[8], m9 = world[9], m10 = world[10];
            const m12 = world[12], m13 = world[13], m14 = world[14];

            for (let v = 0; v < posAcc.count; v++) {
              const lx = posAcc.data[v * 3];
              const ly = posAcc.data[v * 3 + 1];
              const lz = posAcc.data[v * 3 + 2];
              const wx = m0 * lx + m4 * ly + m8 * lz + m12;
              const wy = m1 * lx + m5 * ly + m9 * lz + m13;
              const wz = m2 * lx + m6 * ly + m10 * lz + m14;
              if (!Number.isFinite(wx) || !Number.isFinite(wy) || !Number.isFinite(wz)) {
                nanInfCount++;
              }
              worldVerts[v * 3] = wx;
              worldVerts[v * 3 + 1] = wy;
              worldVerts[v * 3 + 2] = wz;
            }

            let idxArr = null;
            if (typeof prim.indices === 'number') {
              const idxAcc = readAccessor(doc, buffers, prim.indices);
              idxArr = idxAcc.data;
            }

            const getIndex = idxArr ? (k) => idxArr[k] : (k) => k;
            const idxCount = idxArr ? idxArr.length : posAcc.count;

            // Validate complete index buffer (no silent skipping of trailing/corrupt indices)
            if (mode === 4 && idxCount % 3 !== 0) {
              throw makeError(
                'CORRUPT_INDEX',
                `${displayName} primitive ${pIdx} has ${idxCount} triangle-list indices (not divisible by 3).`
              );
            }
            if ((mode === 5 || mode === 6) && idxCount > 0 && idxCount < 3) {
              throw makeError(
                'CORRUPT_INDEX',
                `${displayName} primitive ${pIdx} has only ${idxCount} indices for triangle strip/fan.`
              );
            }
            for (let k = 0; k < idxCount; k++) {
              const iv = getIndex(k);
              if (!Number.isInteger(iv) || iv < 0 || iv >= posAcc.count) {
                throw makeError(
                  'CORRUPT_INDEX',
                  `${displayName} primitive ${pIdx} contains out-of-range vertex index ${iv} at position ${k} (vertex count: ${posAcc.count}).`
                );
              }
            }

            const pushTri = (ia, ib, ic) => {
              triCoords.push(
                worldVerts[ia * 3], worldVerts[ia * 3 + 1], worldVerts[ia * 3 + 2],
                worldVerts[ib * 3], worldVerts[ib * 3 + 1], worldVerts[ib * 3 + 2],
                worldVerts[ic * 3], worldVerts[ic * 3 + 1], worldVerts[ic * 3 + 2]
              );
            };

            if (mode === 4) {
              for (let k = 0; k + 2 < idxCount; k += 3) {
                pushTri(getIndex(k), getIndex(k + 1), getIndex(k + 2));
              }
            } else if (mode === 5) {
              for (let k = 0; k + 2 < idxCount; k++) {
                const a = getIndex(k), b = getIndex(k + 1), c = getIndex(k + 2);
                if (k % 2 === 0) pushTri(a, b, c);
                else pushTri(b, a, c);
              }
            } else if (mode === 6) {
              const a = getIndex(0);
              for (let k = 1; k + 1 < idxCount; k++) {
                pushTri(a, getIndex(k), getIndex(k + 1));
              }
            }
          }

          if (triCoords.length > 0 || nanInfCount > 0) {
            parts.push({
              index: parts.length,
              nodeIndex: nodeIdx,
              name: displayName,
              rawName,
              det,
              mirrored: det < 0,
              skipPairs: isDeformed(node, mesh) || det === 0,
              vertexCount,
              nanInfCount,
              materialCount: matSet.size,
              rawTris: new Float64Array(triCoords),
            });
          }
        }
      }

      if (Array.isArray(node.children)) {
        for (const childIdx of node.children) {
          if (walk(childIdx, world)) hasMeshInSubtree = true;
        }
      }

      if (!hasMeshInSubtree) {
        emptyNodes.push(node.name || `node_${nodeIdx}`);
      }
      return hasMeshInSubtree;
    }

    const identity = mat4Identity();
    for (const rootIdx of roots) {
      walk(rootIdx, identity);
    }
    finish();

    return {
      parts,
      emptyNodes,
      unsupportedPrimitives,
      totalNodes: nodes.length,
      materialCount: (doc.materials || []).length,
      generator: (doc.asset && doc.asset.generator) || 'Unknown',
    };
  }

  /* ------------------------------------------------------------------ */
  /* 3. Per-Part Topology + Connected Shell Decomposition               */
  /* ------------------------------------------------------------------ */

  function analyzePartAndShells(part) {
    const raw = part.rawTris;
    const triCount = raw.length / 9;
    const orientedTris = new Float64Array(raw.length);
    const triDegenerate = new Uint8Array(triCount);
    const triWIds = new Int32Array(triCount * 3);
    const triRawVol6 = new Float64Array(triCount);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let totalRawSignedVol6 = 0;
    let totalDegenerate = 0;

    const vertMap = new Map();
    const uniqueVerts = [];
    const undirEdgeToTris = new Map(); // "u_v" (u<v) -> [triIdx, ...]
    const seenFaceKeys = new Set();
    let duplicateFaces = 0;

    function weldId(x, y, z) {
      const kx = Math.round(x * 1e6);
      const ky = Math.round(y * 1e6);
      const kz = Math.round(z * 1e6);
      const key = `${kx},${ky},${kz}`;
      let id = vertMap.get(key);
      if (id === undefined) {
        id = uniqueVerts.length / 3;
        vertMap.set(key, id);
        uniqueVerts.push(x, y, z);
      }
      return id;
    }

    for (let t = 0; t < triCount; t++) {
      const o = t * 9;
      const ax = raw[o],     ay = raw[o + 1], az = raw[o + 2];
      const bx = raw[o + 3], by = raw[o + 4], bz = raw[o + 5];
      const cx = raw[o + 6], cy = raw[o + 7], cz = raw[o + 8];

      if (
        !Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az) ||
        !Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz) ||
        !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)
      ) {
        triDegenerate[t] = 1;
        totalDegenerate++;
        continue;
      }

      const crx = by * cz - bz * cy;
      const cry = bz * cx - bx * cz;
      const crz = bx * cy - by * cx;
      const rv6 = ax * crx + ay * cry + az * crz;
      triRawVol6[t] = rv6;
      totalRawSignedVol6 += rv6;

      // Mirror-compensated winding for topology & BVH
      const v0x = ax, v0y = ay, v0z = az;
      const v1x = part.mirrored ? cx : bx;
      const v1y = part.mirrored ? cy : by;
      const v1z = part.mirrored ? cz : bz;
      const v2x = part.mirrored ? bx : cx;
      const v2y = part.mirrored ? by : cy;
      const v2z = part.mirrored ? bz : cz;

      orientedTris[o] = v0x; orientedTris[o + 1] = v0y; orientedTris[o + 2] = v0z;
      orientedTris[o + 3] = v1x; orientedTris[o + 4] = v1y; orientedTris[o + 5] = v1z;
      orientedTris[o + 6] = v2x; orientedTris[o + 7] = v2y; orientedTris[o + 8] = v2z;

      const tMinX = Math.min(v0x, v1x, v2x);
      const tMinY = Math.min(v0y, v1y, v2y);
      const tMinZ = Math.min(v0z, v1z, v2z);
      const tMaxX = Math.max(v0x, v1x, v2x);
      const tMaxY = Math.max(v0y, v1y, v2y);
      const tMaxZ = Math.max(v0z, v1z, v2z);
      if (tMinX < minX) minX = tMinX;
      if (tMinY < minY) minY = tMinY;
      if (tMinZ < minZ) minZ = tMinZ;
      if (tMaxX > maxX) maxX = tMaxX;
      if (tMaxY > maxY) maxY = tMaxY;
      if (tMaxZ > maxZ) maxZ = tMaxZ;

      const e1x = v1x - v0x, e1y = v1y - v0y, e1z = v1z - v0z;
      const e2x = v2x - v0x, e2y = v2y - v0y, e2z = v2z - v0z;
      const e3x = v2x - v1x, e3y = v2y - v1y, e3z = v2z - v1z;
      const l1 = e1x * e1x + e1y * e1y + e1z * e1z;
      const l2 = e2x * e2x + e2y * e2y + e2z * e2z;
      const l3 = e3x * e3x + e3y * e3y + e3z * e3z;
      const longestSq = Math.max(l1, l2, l3);
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const nLen = Math.hypot(nx, ny, nz);
      if (!Number.isFinite(nLen) || nLen <= longestSq * 1e-12 || longestSq === 0) {
        triDegenerate[t] = 1;
        totalDegenerate++;
        continue;
      }

      const i0 = weldId(v0x, v0y, v0z);
      const i1 = weldId(v1x, v1y, v1z);
      const i2 = weldId(v2x, v2y, v2z);
      triWIds[t * 3] = i0;
      triWIds[t * 3 + 1] = i1;
      triWIds[t * 3 + 2] = i2;

      // Detect duplicate / coincident triangles within the same mesh node
      const fk = i0 <= i1
        ? (i1 <= i2 ? `${i0}_${i1}_${i2}` : (i0 <= i2 ? `${i0}_${i2}_${i1}` : `${i2}_${i0}_${i1}`))
        : (i0 <= i2 ? `${i1}_${i0}_${i2}` : (i1 <= i2 ? `${i1}_${i2}_${i0}` : `${i2}_${i1}_${i0}`));
      if (seenFaceKeys.has(fk)) {
        duplicateFaces++;
      } else {
        seenFaceKeys.add(fk);
      }

      const pairs = [[i0, i1], [i1, i2], [i2, i0]];
      for (let k = 0; k < 3; k++) {
        const u = pairs[k][0], v = pairs[k][1];
        if (u === v) continue;
        const ek = u < v ? `${u}_${v}` : `${v}_${u}`;
        let list = undirEdgeToTris.get(ek);
        if (!list) {
          list = [];
          undirEdgeToTris.set(ek, list);
        }
        list.push(t);
      }
    }

    // Connected-component decomposition across shared welded edges
    const visitedTri = new Uint8Array(triCount);
    const rawShells = [];
    for (let t = 0; t < triCount; t++) {
      if (triDegenerate[t] || visitedTri[t]) continue;
      const comp = [];
      const queue = [t];
      visitedTri[t] = 1;
      for (let h = 0; h < queue.length; h++) {
        const cur = queue[h];
        comp.push(cur);
        const i0 = triWIds[cur * 3], i1 = triWIds[cur * 3 + 1], i2 = triWIds[cur * 3 + 2];
        const edges = [[i0, i1], [i1, i2], [i2, i0]];
        for (let k = 0; k < 3; k++) {
          const u = edges[k][0], v = edges[k][1];
          if (u === v) continue;
          const ek = u < v ? `${u}_${v}` : `${v}_${u}`;
          const nbrs = undirEdgeToTris.get(ek);
          if (!nbrs) continue;
          for (let j = 0; j < nbrs.length; j++) {
            const nt = nbrs[j];
            if (!visitedTri[nt]) {
              visitedTri[nt] = 1;
              queue.push(nt);
            }
          }
        }
      }
      rawShells.push(comp);
    }

    // Build independent shell units (each shell gets its own signed volume, topology, bbox, BVH)
    const shells = [];
    let partBoundary = 0;
    let partNonManifold = 0;
    let partInconsistentWinding = 0;

    for (let sIdx = 0; sIdx < rawShells.length; sIdx++) {
      const comp = rawShells[sIdx];
      const sTriCount = comp.length;
      const sTris = new Float64Array(sTriCount * 9);
      const sTriBoxes = new Float64Array(sTriCount * 6);
      const sEdgeCounts = new Map();
      const sVertSet = new Set();

      let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
      let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;
      let sRawVol6 = 0;

      for (let k = 0; k < sTriCount; k++) {
        const origT = comp[k];
        const srcO = origT * 9;
        const dstO = k * 9;
        const v0x = orientedTris[srcO],     v0y = orientedTris[srcO + 1], v0z = orientedTris[srcO + 2];
        const v1x = orientedTris[srcO + 3], v1y = orientedTris[srcO + 4], v1z = orientedTris[srcO + 5];
        const v2x = orientedTris[srcO + 6], v2y = orientedTris[srcO + 7], v2z = orientedTris[srcO + 8];

        sTris[dstO] = v0x; sTris[dstO + 1] = v0y; sTris[dstO + 2] = v0z;
        sTris[dstO + 3] = v1x; sTris[dstO + 4] = v1y; sTris[dstO + 5] = v1z;
        sTris[dstO + 6] = v2x; sTris[dstO + 7] = v2y; sTris[dstO + 8] = v2z;
        sRawVol6 += triRawVol6[origT];

        const tMinX = Math.min(v0x, v1x, v2x), tMinY = Math.min(v0y, v1y, v2y), tMinZ = Math.min(v0z, v1z, v2z);
        const tMaxX = Math.max(v0x, v1x, v2x), tMaxY = Math.max(v0y, v1y, v2y), tMaxZ = Math.max(v0z, v1z, v2z);
        const bo = k * 6;
        sTriBoxes[bo] = tMinX; sTriBoxes[bo + 1] = tMinY; sTriBoxes[bo + 2] = tMinZ;
        sTriBoxes[bo + 3] = tMaxX; sTriBoxes[bo + 4] = tMaxY; sTriBoxes[bo + 5] = tMaxZ;

        if (tMinX < sMinX) sMinX = tMinX;
        if (tMinY < sMinY) sMinY = tMinY;
        if (tMinZ < sMinZ) sMinZ = tMinZ;
        if (tMaxX > sMaxX) sMaxX = tMaxX;
        if (tMaxY > sMaxY) sMaxY = tMaxY;
        if (tMaxZ > sMaxZ) sMaxZ = tMaxZ;

        const i0 = triWIds[origT * 3], i1 = triWIds[origT * 3 + 1], i2 = triWIds[origT * 3 + 2];
        sVertSet.add(i0); sVertSet.add(i1); sVertSet.add(i2);
        const de = [[i0, i1], [i1, i2], [i2, i0]];
        for (let e = 0; e < 3; e++) {
          const u = de[e][0], v = de[e][1];
          if (u === v) continue;
          const ek = `${u}_${v}`;
          sEdgeCounts.set(ek, (sEdgeCounts.get(ek) || 0) + 1);
        }
      }

      let boundaryEdges = 0;
      let nonManifoldEdges = 0;
      let inconsistentWindingEdges = 0;
      const seenU = new Set();
      for (const [ek, fwd] of sEdgeCounts.entries()) {
        const sep = ek.indexOf('_');
        const u = ek.slice(0, sep);
        const v = ek.slice(sep + 1);
        const undir = u < v ? `${u}_${v}` : `${v}_${u}`;
        if (seenU.has(undir)) continue;
        seenU.add(undir);
        const rev = sEdgeCounts.get(`${v}_${u}`) || 0;
        const tot = fwd + rev;
        if (tot === 1) boundaryEdges++;
        else if (tot > 2) nonManifoldEdges++;
        else if (tot === 2 && (fwd === 2 || rev === 2)) inconsistentWindingEdges++;
      }

      partBoundary += boundaryEdges;
      partNonManifold += nonManifoldEdges;
      partInconsistentWinding += inconsistentWindingEdges;

      const sRawSignedVol = sRawVol6 / 6.0;
      const sOrientedVol = part.mirrored ? -sRawSignedVol : sRawSignedVol;
      const sWatertight = (
        sTriCount > 0 &&
        boundaryEdges === 0 &&
        nonManifoldEdges === 0 &&
        inconsistentWindingEdges === 0
      );
      const sInvertedInward = !part.mirrored && sWatertight && sRawSignedVol < -1e-12;

      // If closed shell is inward-wound, flip a working copy for solid-containment math
      if (sInvertedInward) {
        for (let k = 0; k < sTriCount; k++) {
          const o = k * 9;
          const tx = sTris[o + 3], ty = sTris[o + 4], tz = sTris[o + 5];
          sTris[o + 3] = sTris[o + 6]; sTris[o + 4] = sTris[o + 7]; sTris[o + 5] = sTris[o + 8];
          sTris[o + 6] = tx; sTris[o + 7] = ty; sTris[o + 8] = tz;
        }
      }
      const sSolidCertified = sWatertight && Math.abs(sOrientedVol) > 1e-12;

      const sUniqueVerts = new Float64Array(sVertSet.size * 3);
      let ptr = 0;
      for (const vid of sVertSet) {
        sUniqueVerts[ptr++] = uniqueVerts[vid * 3];
        sUniqueVerts[ptr++] = uniqueVerts[vid * 3 + 1];
        sUniqueVerts[ptr++] = uniqueVerts[vid * 3 + 2];
      }

      const shellName = rawShells.length === 1 ? part.name : `${part.name} (shell ${sIdx + 1})`;
      shells.push({
        name: shellName,
        partName: part.name,
        nodeIndex: part.nodeIndex,
        shellIndex: sIdx,
        triCount: sTriCount,
        tris: sTris,
        triBoxes: sTriBoxes,
        uniqueVerts: sUniqueVerts,
        box: [sMinX, sMinY, sMinZ, sMaxX, sMaxY, sMaxZ],
        center: [(sMinX + sMaxX) * 0.5, (sMinY + sMaxY) * 0.5, (sMinZ + sMaxZ) * 0.5],
        boundaryEdges,
        nonManifoldEdges,
        inconsistentWindingEdges,
        rawSignedVolume: sRawSignedVol,
        orientedVolume: Math.abs(sOrientedVol),
        watertight: sWatertight,
        invertedInward: sInvertedInward,
        solidCertified: sSolidCertified,
        _bvh: null,
      });
    }

    const rawSignedVolume = totalRawSignedVol6 / 6.0;
    const partWatertight = (
      triCount > 0 &&
      part.nanInfCount === 0 &&
      totalDegenerate === 0 &&
      shells.length > 0 &&
      shells.every((s) => s.watertight)
    );

    part.triCount = triCount;
    part.weldedVertexCount = uniqueVerts.length / 3;
    part.box = [minX, minY, minZ, maxX, maxY, maxZ];
    part.center = [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5];
    part.size = [maxX - minX, maxY - minY, maxZ - minZ];
    part.degenerateCount = totalDegenerate;
    part.duplicateFaces = duplicateFaces;
    part.boundaryEdges = partBoundary;
    part.nonManifoldEdges = partNonManifold;
    part.inconsistentWindingEdges = partInconsistentWinding;
    part.rawSignedVolume = rawSignedVolume;
    part.watertight = partWatertight && duplicateFaces === 0;
    part.shells = shells;
  }

  function boxGapArr(a, ao, b, bo) {
    const dx = Math.max(0, a[ao] - b[bo + 3], b[bo] - a[ao + 3]);
    const dy = Math.max(0, a[ao + 1] - b[bo + 4], b[bo + 1] - a[ao + 4]);
    const dz = Math.max(0, a[ao + 2] - b[bo + 5], b[bo + 2] - a[ao + 5]);
    return Math.hypot(dx, dy, dz);
  }

  function boxGap(a, b) {
    const dx = Math.max(0, a[0] - b[3], b[0] - a[3]);
    const dy = Math.max(0, a[1] - b[4], b[1] - a[4]);
    const dz = Math.max(0, a[2] - b[5], b[2] - a[5]);
    return Math.hypot(dx, dy, dz);
  }

  function boxOverlapVolume(a, b) {
    const ox = Math.min(a[3], b[3]) - Math.max(a[0], b[0]);
    const oy = Math.min(a[4], b[4]) - Math.max(a[1], b[1]);
    const oz = Math.min(a[5], b[5]) - Math.max(a[2], b[2]);
    return ox > 0 && oy > 0 && oz > 0 ? ox * oy * oz : 0;
  }

  function buildBVHNode(triBoxes, ids, knownBox) {
    let box = knownBox;
    if (!box) {
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < ids.length; i++) {
        const bo = ids[i] * 6;
        if (triBoxes[bo] < minX) minX = triBoxes[bo];
        if (triBoxes[bo + 1] < minY) minY = triBoxes[bo + 1];
        if (triBoxes[bo + 2] < minZ) minZ = triBoxes[bo + 2];
        if (triBoxes[bo + 3] > maxX) maxX = triBoxes[bo + 3];
        if (triBoxes[bo + 4] > maxY) maxY = triBoxes[bo + 4];
        if (triBoxes[bo + 5] > maxZ) maxZ = triBoxes[bo + 5];
      }
      box = [minX, minY, minZ, maxX, maxY, maxZ];
    }
    return { box, ids, left: null, right: null };
  }

  function ensureChildren(node, triBoxes) {
    if (node.left) return;
    const dx = node.box[3] - node.box[0];
    const dy = node.box[4] - node.box[1];
    const dz = node.box[5] - node.box[2];
    const axis = dx >= dy && dx >= dz ? 0 : (dy >= dz ? 1 : 2);
    const ids = node.ids.slice();
    ids.sort((i, j) => (triBoxes[i * 6 + axis] + triBoxes[i * 6 + axis + 3]) - (triBoxes[j * 6 + axis] + triBoxes[j * 6 + axis + 3]));
    const mid = ids.length >> 1;
    node.left = buildBVHNode(triBoxes, ids.slice(0, mid), null);
    node.right = buildBVHNode(triBoxes, ids.slice(mid), null);
  }

  function getBVH(shell) {
    if (!shell._bvh) {
      const ids = new Array(shell.triCount);
      for (let i = 0; i < shell.triCount; i++) ids[i] = i;
      shell._bvh = buildBVHNode(shell.triBoxes, ids, shell.box);
    }
    return shell._bvh;
  }

  /* ------------------------------------------------------------------ */
  /* 4. Exact Geometric Primitives                                      */
  /* ------------------------------------------------------------------ */

  function closestPointOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const apx = px - ax, apy = py - ay, apz = pz - az;
    const d1 = abx * apx + aby * apy + abz * apz;
    const d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0) return [ax, ay, az];

    const bpx = px - bx, bpy = py - by, bpz = pz - bz;
    const d3 = abx * bpx + aby * bpy + abz * bpz;
    const d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3) return [bx, by, bz];

    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3);
      return [ax + v * abx, ay + v * aby, az + v * abz];
    }

    const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
    const d5 = abx * cpx + aby * cpy + abz * cpz;
    const d6 = acx * cpx + acy * cpy + acz * cpz;
    if (d6 >= 0 && d5 <= d6) return [cx, cy, cz];

    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6);
      return [ax + w * acx, ay + w * acy, az + w * acz];
    }

    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
      const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
      return [bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)];
    }

    const denom = 1.0 / (va + vb + vc);
    const v = vb * denom;
    const w = vc * denom;
    return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
  }

  function closestSegmentSegment(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z) {
    const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
    const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
    const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
    const a = d1x * d1x + d1y * d1y + d1z * d1z;
    const e = d2x * d2x + d2y * d2y + d2z * d2z;
    const f = d2x * rx + d2y * ry + d2z * rz;

    let s = 0, t = 0;
    if (a <= 1e-20 && e <= 1e-20) {
      s = 0; t = 0;
    } else if (a <= 1e-20) {
      s = 0;
      t = Math.min(1, Math.max(0, f / e));
    } else {
      const c = d1x * rx + d1y * ry + d1z * rz;
      if (e <= 1e-20) {
        t = 0;
        s = Math.min(1, Math.max(0, -c / a));
      } else {
        const b = d1x * d2x + d1y * d2y + d1z * d2z;
        const denom = a * e - b * b;
        s = denom !== 0 ? Math.min(1, Math.max(0, (b * f - c * e) / denom)) : 0;
        t = (b * s + f) / e;
        if (t < 0) {
          t = 0;
          s = Math.min(1, Math.max(0, -c / a));
        } else if (t > 1) {
          t = 1;
          s = Math.min(1, Math.max(0, (b - c) / a));
        }
      }
    }
    const c1x = p1x + d1x * s, c1y = p1y + d1y * s, c1z = p1z + d1z * s;
    const c2x = p2x + d2x * t, c2y = p2y + d2y * t, c2z = p2z + d2z * t;
    const dx = c1x - c2x, dy = c1y - c2y, dz = c1z - c2z;
    return { dist2: dx * dx + dy * dy + dz * dz, p: [c1x, c1y, c1z], q: [c2x, c2y, c2z] };
  }

  function triangleUnitNormal(tris, idx) {
    const o = idx * 9;
    const e1x = tris[o + 3] - tris[o], e1y = tris[o + 4] - tris[o + 1], e1z = tris[o + 5] - tris[o + 2];
    const e2x = tris[o + 6] - tris[o], e2y = tris[o + 7] - tris[o + 1], e2z = tris[o + 8] - tris[o + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz);
    if (l <= 1e-20) return null;
    return [nx / l, ny / l, nz / l];
  }

  function sectionInterval(tris, idx, heights, dir) {
    const o = idx * 9;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 3; i++) {
      const prev = (i + 2) % 3;
      const h = heights[i];
      const hp = heights[prev];
      const xi = tris[o + i * 3], yi = tris[o + i * 3 + 1], zi = tris[o + i * 3 + 2];
      if (h === 0) {
        const proj = xi * dir[0] + yi * dir[1] + zi * dir[2];
        if (proj < lo) lo = proj;
        if (proj > hi) hi = proj;
      } else if (h * hp < 0) {
        const t = h / (h - hp);
        const xp = tris[o + prev * 3], yp = tris[o + prev * 3 + 1], zp = tris[o + prev * 3 + 2];
        const px = xi + (xp - xi) * t;
        const py = yi + (yp - yi) * t;
        const pz = zi + (zp - zi) * t;
        const proj = px * dir[0] + py * dir[1] + pz * dir[2];
        if (proj < lo) lo = proj;
        if (proj > hi) hi = proj;
      }
    }
    return [lo, hi];
  }

  // Strict transverse triangle-triangle crossing
  function trianglesCrossing(trisA, idxA, trisB, idxB) {
    const na = triangleUnitNormal(trisA, idxA);
    const nb = triangleUnitNormal(trisB, idxB);
    if (!na || !nb) return false;

    const oA = idxA * 9, oB = idxB * 9;
    const ha0 = (trisA[oA] - trisB[oB]) * nb[0] + (trisA[oA + 1] - trisB[oB + 1]) * nb[1] + (trisA[oA + 2] - trisB[oB + 2]) * nb[2];
    const ha1 = (trisA[oA + 3] - trisB[oB]) * nb[0] + (trisA[oA + 4] - trisB[oB + 1]) * nb[1] + (trisA[oA + 5] - trisB[oB + 2]) * nb[2];
    const ha2 = (trisA[oA + 6] - trisB[oB]) * nb[0] + (trisA[oA + 7] - trisB[oB + 1]) * nb[1] + (trisA[oA + 8] - trisB[oB + 2]) * nb[2];
    if (Math.min(ha0, ha1, ha2) >= -CONTACT_EPS || Math.max(ha0, ha1, ha2) <= CONTACT_EPS) return false;

    const hb0 = (trisB[oB] - trisA[oA]) * na[0] + (trisB[oB + 1] - trisA[oA + 1]) * na[1] + (trisB[oB + 2] - trisA[oA + 2]) * na[2];
    const hb1 = (trisB[oB + 3] - trisA[oA]) * na[0] + (trisB[oB + 4] - trisA[oA + 1]) * na[1] + (trisB[oB + 5] - trisA[oA + 2]) * na[2];
    const hb2 = (trisB[oB + 6] - trisA[oA]) * na[0] + (trisB[oB + 7] - trisA[oA + 1]) * na[1] + (trisB[oB + 8] - trisA[oA + 2]) * na[2];
    if (Math.min(hb0, hb1, hb2) >= -CONTACT_EPS || Math.max(hb0, hb1, hb2) <= CONTACT_EPS) return false;

    const dx = na[1] * nb[2] - na[2] * nb[1];
    const dy = na[2] * nb[0] - na[0] * nb[2];
    const dz = na[0] * nb[1] - na[1] * nb[0];
    const dLen = Math.hypot(dx, dy, dz);
    if (dLen <= 1e-12) return false;
    const dir = [dx / dLen, dy / dLen, dz / dLen];

    const [x, y] = sectionInterval(trisA, idxA, [ha0, ha1, ha2], dir);
    const [u, v] = sectionInterval(trisB, idxB, [hb0, hb1, hb2], dir);
    return Math.min(y, v) - Math.max(x, u) > CONTACT_EPS;
  }

  // 2D convex polygon clipping (Sutherland-Hodgman) to check strict positive overlap area
  // of two coplanar same-side triangles
  function sameSideCoplanarOverlap(trisA, idxA, trisB, idxB) {
    const na = triangleUnitNormal(trisA, idxA);
    const nb = triangleUnitNormal(trisB, idxB);
    if (!na || !nb) return false;
    const facing = na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2];
    if (facing < 1 - 1e-6) return false; // only same-facing coplanar faces indicate overlap, not opposed external contact

    const oA = idxA * 9, oB = idxB * 9;
    for (let k = 0; k < 3; k++) {
      const dist = Math.abs(
        (trisB[oB + k * 3] - trisA[oA]) * na[0] +
        (trisB[oB + k * 3 + 1] - trisA[oA + 1]) * na[1] +
        (trisB[oB + k * 3 + 2] - trisA[oA + 2]) * na[2]
      );
      if (dist > CONTACT_EPS) return false;
    }

    // Project onto dominant 2D plane
    const ax = Math.abs(na[0]), ay = Math.abs(na[1]), az = Math.abs(na[2]);
    let uAxis = 0, vAxis = 1;
    if (ax >= ay && ax >= az) { uAxis = 1; vAxis = 2; }
    else if (ay >= az) { uAxis = 0; vAxis = 2; }

    let poly = [
      [trisA[oA + uAxis], trisA[oA + vAxis]],
      [trisA[oA + 3 + uAxis], trisA[oA + 3 + vAxis]],
      [trisA[oA + 6 + uAxis], trisA[oA + 6 + vAxis]],
    ];
    const clip = [
      [trisB[oB + uAxis], trisB[oB + vAxis]],
      [trisB[oB + 3 + uAxis], trisB[oB + 3 + vAxis]],
      [trisB[oB + 6 + uAxis], trisB[oB + 6 + vAxis]],
    ];

    const area2 = (pts) => {
      let s = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        s += p[0] * q[1] - q[0] * p[1];
      }
      return s;
    };
    if (area2(clip) < 0) clip.reverse();
    if (area2(poly) < 0) poly.reverse();

    for (let e = 0; e < 3 && poly.length > 0; e++) {
      const c0 = clip[e], c1 = clip[(e + 1) % 3];
      const ex = c1[0] - c0[0], ey = c1[1] - c0[1];
      const inside = (p) => ex * (p[1] - c0[1]) - ey * (p[0] - c0[0]) >= -1e-12;
      const out = [];
      for (let i = 0; i < poly.length; i++) {
        const cur = poly[i];
        const prev = poly[(i + poly.length - 1) % poly.length];
        const curIn = inside(cur);
        const prevIn = inside(prev);
        if (curIn !== prevIn) {
          const sx = cur[0] - prev[0], sy = cur[1] - prev[1];
          const denom = ex * sy - ey * sx;
          if (Math.abs(denom) > 1e-18) {
            const t = ((c0[0] - prev[0]) * ey - (c0[1] - prev[1]) * ex) / (-denom);
            out.push([prev[0] + t * sx, prev[1] + t * sy]);
          }
        }
        if (curIn) out.push(cur);
      }
      poly = out;
    }
    return poly.length >= 3 && Math.abs(area2(poly)) * 0.5 > 1e-9;
  }

  function triangleTriangleDistance(trisA, idxA, trisB, idxB) {
    if (trianglesCrossing(trisA, idxA, trisB, idxB)) {
      const oA = idxA * 9;
      const mid = [
        (trisA[oA] + trisA[oA + 3] + trisA[oA + 6]) / 3,
        (trisA[oA + 1] + trisA[oA + 4] + trisA[oA + 7]) / 3,
        (trisA[oA + 2] + trisA[oA + 5] + trisA[oA + 8]) / 3,
      ];
      return { dist: 0, p: mid, q: mid };
    }
    const oA = idxA * 9, oB = idxB * 9;
    const a0x = trisA[oA],     a0y = trisA[oA + 1], a0z = trisA[oA + 2];
    const a1x = trisA[oA + 3], a1y = trisA[oA + 4], a1z = trisA[oA + 5];
    const a2x = trisA[oA + 6], a2y = trisA[oA + 7], a2z = trisA[oA + 8];
    const b0x = trisB[oB],     b0y = trisB[oB + 1], b0z = trisB[oB + 2];
    const b1x = trisB[oB + 3], b1y = trisB[oB + 4], b1z = trisB[oB + 5];
    const b2x = trisB[oB + 6], b2y = trisB[oB + 7], b2z = trisB[oB + 8];

    let bestD2 = Infinity;
    let bestP = null, bestQ = null;
    const consider = (px, py, pz, qx, qy, qz) => {
      const dx = px - qx, dy = py - qy, dz = pz - qz;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestP = [px, py, pz];
        bestQ = [qx, qy, qz];
      }
    };

    const aVerts = [[a0x, a0y, a0z], [a1x, a1y, a1z], [a2x, a2y, a2z]];
    const bVerts = [[b0x, b0y, b0z], [b1x, b1y, b1z], [b2x, b2y, b2z]];
    for (let i = 0; i < 3; i++) {
      const v = aVerts[i];
      const q = closestPointOnTriangle(v[0], v[1], v[2], b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z);
      consider(v[0], v[1], v[2], q[0], q[1], q[2]);
      if (bestD2 <= 1e-18) return { dist: 0, p: bestP, q: bestQ };
    }
    for (let i = 0; i < 3; i++) {
      const v = bVerts[i];
      const p = closestPointOnTriangle(v[0], v[1], v[2], a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z);
      consider(p[0], p[1], p[2], v[0], v[1], v[2]);
      if (bestD2 <= 1e-18) return { dist: 0, p: bestP, q: bestQ };
    }
    for (let i = 0; i < 3; i++) {
      const a0 = aVerts[i], a1 = aVerts[(i + 1) % 3];
      for (let j = 0; j < 3; j++) {
        const b0 = bVerts[j], b1 = bVerts[(j + 1) % 3];
        const res = closestSegmentSegment(
          a0[0], a0[1], a0[2], a1[0], a1[1], a1[2],
          b0[0], b0[1], b0[2], b1[0], b1[1], b1[2]
        );
        if (res.dist2 < bestD2) {
          bestD2 = res.dist2;
          bestP = res.p;
          bestQ = res.q;
          if (bestD2 <= 1e-18) return { dist: 0, p: bestP, q: bestQ };
        }
      }
    }
    return { dist: Math.sqrt(bestD2), p: bestP, q: bestQ };
  }

  // Charge even rejected point queries, plus distance, ray and winding work.
  function chargeTest(tracker) {
    if (tracker.triTests >= tracker.maxTriTests) {
      tracker.exhausted = true;
      return false;
    }
    tracker.triTests++;
    return true;
  }

  function pointToShellDistance(px, py, pz, shell, tracker) {
    let bestD2 = Infinity;
    const pBox = [px, py, pz, px, py, pz];
    const stack = [getBVH(shell)];
    const tris = shell.tris;
    const triBoxes = shell.triBoxes;

    while (stack.length > 0) {
      const node = stack.pop();
      const gap = boxGap(pBox, node.box);
      if (gap * gap >= bestD2) continue;
      if (node.ids.length <= 6) {
        for (let k = 0; k < node.ids.length; k++) {
          const ti = node.ids[k];
          if (!chargeTest(tracker)) return Infinity;
          const tg = boxGapArr(pBox, 0, triBoxes, ti * 6);
          if (tg * tg >= bestD2) continue;
          const o = ti * 9;
          const q = closestPointOnTriangle(
            px, py, pz,
            tris[o], tris[o + 1], tris[o + 2],
            tris[o + 3], tris[o + 4], tris[o + 5],
            tris[o + 6], tris[o + 7], tris[o + 8]
          );
          const dx = px - q[0], dy = py - q[1], dz = pz - q[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) bestD2 = d2;
        }
      } else {
        ensureChildren(node, triBoxes);
        const gL = boxGap(pBox, node.left.box);
        const gR = boxGap(pBox, node.right.box);
        if (gL < gR) {
          if (gR * gR < bestD2) stack.push(node.right);
          if (gL * gL < bestD2) stack.push(node.left);
        } else {
          if (gL * gL < bestD2) stack.push(node.left);
          if (gR * gR < bestD2) stack.push(node.right);
        }
      }
    }
    return Math.sqrt(bestD2);
  }

  function pointStateInSolid(px, py, pz, target, tracker) {
    if (!chargeTest(tracker)) return 'unknown';
    const pBox = [px, py, pz, px, py, pz];
    if (boxGap(pBox, target.box) > CONTACT_EPS) return 'outside';
    const surfDist = pointToShellDistance(px, py, pz, target, tracker);
    if (tracker.exhausted) return 'unknown';
    if (surfDist <= CONTACT_EPS) return 'boundary';

    let total = 0;
    let ambiguous = false;
    const stack = [getBVH(target)];
    const tris = target.tris;
    const triBoxes = target.triBoxes;

    while (stack.length > 0 && !ambiguous) {
      const node = stack.pop();
      const b = node.box;
      if (b[3] < px || py < b[1] || py > b[4] || pz < b[2] || pz > b[5]) continue;
      if (node.ids.length > 6) {
        ensureChildren(node, triBoxes);
        stack.push(node.left, node.right);
        continue;
      }
      for (let k = 0; k < node.ids.length; k++) {
        if (!chargeTest(tracker)) return 'unknown';
        const ti = node.ids[k];
        const o = ti * 9;
        const ax = tris[o],     ay = tris[o + 1], az = tris[o + 2];
        const bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5];
        const cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
        const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
        const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const nLen = Math.hypot(nx, ny, nz);
        if (Math.abs(nx) < 1e-12 * nLen) continue;
        const tRay = (nx * (ax - px) + ny * (ay - py) + nz * (az - pz)) / nx;
        if (tRay <= 0) continue;

        const v0y = ay - py, v0z = az - pz;
        const v1y = by - py, v1z = bz - pz;
        const v2y = cy - py, v2z = cz - pz;
        const b0 = (v2y * v0z - v2z * v0y) / nx;
        const b1 = (v0y * v1z - v0z * v1y) / nx;
        const b2 = (v1y * v2z - v1z * v2y) / nx;
        const minB = Math.min(b0, b1, b2);
        if (minB < -1e-10) continue;
        if (minB <= 1e-10) {
          ambiguous = true;
          break;
        }
        total += nx > 0 ? 1 : -1;
      }
    }

    if (!ambiguous && (total === 0 || total === 1)) {
      return total === 1 ? 'inside' : 'outside';
    }

    let solidAngle = 0;
    for (let ti = 0; ti < target.triCount; ti++) {
      if (!chargeTest(tracker)) return 'unknown';
      const o = ti * 9;
      const ax = tris[o] - px,     ay = tris[o + 1] - py, az = tris[o + 2] - pz;
      const bx = tris[o + 3] - px, by = tris[o + 4] - py, bz = tris[o + 5] - pz;
      const cx = tris[o + 6] - px, cy = tris[o + 7] - py, cz = tris[o + 8] - pz;
      const la = Math.hypot(ax, ay, az);
      const lb = Math.hypot(bx, by, bz);
      const lc = Math.hypot(cx, cy, cz);
      const bcx = by * cz - bz * cy;
      const bcy = bz * cx - bx * cz;
      const bcz = bx * cy - by * cx;
      const num = ax * bcx + ay * bcy + az * bcz;
      const den = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb;
      solidAngle += Math.atan2(num, den);
    }
    const winding = solidAngle / (2 * Math.PI);
    if (Math.abs(winding) < 1e-4) return 'outside';
    return Math.abs(winding - 1) < 1e-4 ? 'inside' : 'unknown';
  }

  /* ------------------------------------------------------------------ */
  /* 5. BVH Pair Queries: Exact Distance, Crossing & Coplanar Overlap   */
  /* ------------------------------------------------------------------ */

  function measureShellDistance(shellA, shellB, maxDist, tracker) {
    const rootGap = boxGap(shellA.box, shellB.box);
    if (rootGap > maxDist + EPS) return null;

    let best = maxDist + EPS;
    let found = false;
    let bestP = null, bestQ = null;
    const trisA = shellA.tris, boxesA = shellA.triBoxes;
    const trisB = shellB.tris, boxesB = shellB.triBoxes;

    const stack = [[getBVH(shellA), getBVH(shellB), rootGap]];
    while (stack.length > 0) {
      const item = stack.pop();
      const x = item[0], y = item[1], g = item[2];
      if (g >= best) continue;

      if (x.ids.length <= 6 && y.ids.length <= 6) {
        for (let i = 0; i < x.ids.length; i++) {
          const ti = x.ids[i];
          for (let j = 0; j < y.ids.length; j++) {
            const tj = y.ids[j];
            const tg = boxGapArr(boxesA, ti * 6, boxesB, tj * 6);
            if (tg >= best) continue;
            if (!chargeTest(tracker)) {
              return found ? { dist: best, p: bestP, q: bestQ } : null;
            }
            const res = triangleTriangleDistance(trisA, ti, trisB, tj);
            if (res.dist < best) {
              best = res.dist;
              bestP = res.p;
              bestQ = res.q;
              found = true;
              if (best <= 1e-7) return { dist: 0, p: bestP, q: bestQ };
            }
          }
        }
      } else if (x.ids.length >= y.ids.length) {
        ensureChildren(x, boxesA);
        const gL = boxGap(x.left.box, y.box);
        const gR = boxGap(x.right.box, y.box);
        if (gL < gR) {
          if (gR < best) stack.push([x.right, y, gR]);
          if (gL < best) stack.push([x.left, y, gL]);
        } else {
          if (gL < best) stack.push([x.left, y, gL]);
          if (gR < best) stack.push([x.right, y, gR]);
        }
      } else {
        ensureChildren(y, boxesB);
        const gL = boxGap(x.box, y.left.box);
        const gR = boxGap(x.box, y.right.box);
        if (gL < gR) {
          if (gR < best) stack.push([x, y.right, gR]);
          if (gL < best) stack.push([x, y.left, gL]);
        } else {
          if (gL < best) stack.push([x, y.left, gL]);
          if (gR < best) stack.push([x, y.right, gR]);
        }
      }
    }
    return found ? { dist: best, p: bestP, q: bestQ } : null;
  }

  function detectShellInterference(shellA, shellB, tracker) {
    if (boxGap(shellA.box, shellB.box) > CONTACT_EPS) return null;

    const trisA = shellA.tris, boxesA = shellA.triBoxes;
    const trisB = shellB.tris, boxesB = shellB.triBoxes;
    const stack = [[getBVH(shellA), getBVH(shellB)]];

    let crossingPairs = 0;
    let crossingCapped = false;
    let sameSidePairs = 0;
    const MAX_CROSSING_PER_PAIR = 64;
    const hitTrisA = new Set();
    const hitTrisB = new Set();
    let sumX = 0, sumY = 0, sumZ = 0;

    while (stack.length > 0 && !crossingCapped) {
      const pair = stack.pop();
      const x = pair[0], y = pair[1];
      if (boxGap(x.box, y.box) > CONTACT_EPS) continue;

      if (x.ids.length <= 6 && y.ids.length <= 6) {
        for (let i = 0; i < x.ids.length && !crossingCapped; i++) {
          const ti = x.ids[i];
          for (let j = 0; j < y.ids.length && !crossingCapped; j++) {
            const tj = y.ids[j];
            if (boxGapArr(boxesA, ti * 6, boxesB, tj * 6) > CONTACT_EPS) continue;
            if (!chargeTest(tracker)) break;
            if (trianglesCrossing(trisA, ti, trisB, tj)) {
              crossingPairs++;
              hitTrisA.add(ti);
              hitTrisB.add(tj);
              const a0 = ti * 6, b0 = tj * 6;
              const ox0 = Math.max(boxesA[a0], boxesB[b0]);
              const oy0 = Math.max(boxesA[a0 + 1], boxesB[b0 + 1]);
              const oz0 = Math.max(boxesA[a0 + 2], boxesB[b0 + 2]);
              const ox1 = Math.min(boxesA[a0 + 3], boxesB[b0 + 3]);
              const oy1 = Math.min(boxesA[a0 + 4], boxesB[b0 + 4]);
              const oz1 = Math.min(boxesA[a0 + 5], boxesB[b0 + 5]);
              sumX += (ox0 + ox1) * 0.5;
              sumY += (oy0 + oy1) * 0.5;
              sumZ += (oz0 + oz1) * 0.5;
              if (crossingPairs >= MAX_CROSSING_PER_PAIR) crossingCapped = true;
            } else if (sameSidePairs < 8 && sameSideCoplanarOverlap(trisA, ti, trisB, tj)) {
              sameSidePairs++;
            }
          }
          if (tracker.exhausted) break;
        }
        if (tracker.exhausted) break;
      } else if (x.ids.length >= y.ids.length) {
        ensureChildren(x, boxesA);
        stack.push([x.left, y], [x.right, y]);
      } else {
        ensureChildren(y, boxesB);
        stack.push([x, y.left], [x, y.right]);
      }
    }

    if (crossingPairs > 0) {
      let depthM = 0;
      let depthMethod = 'open_surface_estimate';
      let deepestPt = null;

      const evalInteriorDepth = (src, dst) => {
        if (!dst.solidCertified) return { maxD: 0, pt: null };
        let maxD = 0;
        let maxPt = null;
        const verts = src.uniqueVerts;
        const dstBox = dst.box;
        const count = verts.length / 3;
        const step = count > 2000 ? Math.ceil(count / 2000) : 1;
        for (let k = 0; k < count; k += step) {
          const vx = verts[k * 3], vy = verts[k * 3 + 1], vz = verts[k * 3 + 2];
          if (
            vx < dstBox[0] || vx > dstBox[3] ||
            vy < dstBox[1] || vy > dstBox[4] ||
            vz < dstBox[2] || vz > dstBox[5]
          ) continue;
          if (tracker.exhausted) break;
          if (pointStateInSolid(vx, vy, vz, dst, tracker) === 'inside') {
            const d = pointToShellDistance(vx, vy, vz, dst, tracker);
            if (tracker.exhausted) break;
            if (d > maxD) {
              maxD = d;
              maxPt = [vx, vy, vz];
            }
          }
        }
        return { maxD, pt: maxPt };
      };

      const rAB = evalInteriorDepth(shellA, shellB);
      const rBA = evalInteriorDepth(shellB, shellA);
      if (rAB.maxD > 0 || rBA.maxD > 0) {
        if (rAB.maxD >= rBA.maxD) {
          depthM = rAB.maxD;
          deepestPt = rAB.pt;
        } else {
          depthM = rBA.maxD;
          deepestPt = rBA.pt;
        }
        depthMethod = 'interior_vertex_distance';
      }

      return {
        type: 'crossing',
        crossingPairs,
        crossingCapped,
        hitTrisA: hitTrisA.size,
        hitTrisB: hitTrisB.size,
        sampleMm: deepestPt ? depthM * 1000 : null,
        depthMethod,
        focusPoint: deepestPt || [sumX / crossingPairs, sumY / crossingPairs, sumZ / crossingPairs],
      };
    }

    // No transverse crossing. Check volumetric overlap, deep enclosure, and same-side coplanar overlap!
    const overlapVol = boxOverlapVolume(shellA.box, shellB.box);
    if (overlapVol <= 1e-12 && sameSidePairs === 0) return null;

    const ix0 = Math.max(shellA.box[0], shellB.box[0]);
    const iy0 = Math.max(shellA.box[1], shellB.box[1]);
    const iz0 = Math.max(shellA.box[2], shellB.box[2]);
    const ix1 = Math.min(shellA.box[3], shellB.box[3]);
    const iy1 = Math.min(shellA.box[4], shellB.box[4]);
    const iz1 = Math.min(shellA.box[5], shellB.box[5]);
    const overlapCenter = [(ix0 + ix1) * 0.5, (iy0 + iy1) * 0.5, (iz0 + iz1) * 0.5];

    if (shellA.solidCertified && shellB.solidCertified) {
      // 1) Check vertices of each shell against the other solid
      for (const [src, dst] of [[shellA, shellB], [shellB, shellA]]) {
        const verts = src.uniqueVerts;
        const vCount = verts.length / 3;
        const step = vCount > 512 ? Math.ceil(vCount / 512) : 1;
        let hasInside = false;
        let hasOutside = false;
        let hasUnknown = false;
        let maxInteriorDist = 0;
        let maxInteriorPt = null;

        for (let k = 0; k < vCount; k += step) {
          const vx = verts[k * 3], vy = verts[k * 3 + 1], vz = verts[k * 3 + 2];
          const st = pointStateInSolid(vx, vy, vz, dst, tracker);
          if (tracker.exhausted) return null;
          if (st === 'inside') {
            hasInside = true;
            const d = pointToShellDistance(vx, vy, vz, dst, tracker);
            if (tracker.exhausted) break;
            if (d > maxInteriorDist) {
              maxInteriorDist = d;
              maxInteriorPt = [vx, vy, vz];
            }
          } else if (st === 'outside') {
            hasOutside = true;
          } else if (st === 'unknown') {
            hasUnknown = true;
          }
        }
        if (tracker.exhausted) return null;
        if (hasInside) {
          if (!hasOutside && !hasUnknown) {
            return { type: 'embedded', inner: src.name, outer: dst.name, focusPoint: src.center };
          }
          return {
            type: 'coplanar_overlap',
            sampleMm: maxInteriorDist * 1000,
            sameSidePairs,
            focusPoint: maxInteriorPt || overlapCenter,
            detailNote: 'solid interior vertices overlap opposing volume',
          };
        }
        if (hasUnknown) {
          return { type: 'containment_undetermined' };
        }
      }

      // Rings on contact planes can leave every vertex on or outside the
      // opposing solid. Check face interiors after testing both vertex sets.
      for (const [src, dst] of [[shellA, shellB], [shellB, shellA]]) {
        const q = src.tris;
        for (let t = 0; t < src.triCount; t++) {
          const o = t * 9;
          const c = [0, 1, 2].map(i => (q[o+i] + q[o+3+i] + q[o+6+i]) / 3);
          const state = pointStateInSolid(c[0], c[1], c[2], dst, tracker);
          if (tracker.exhausted) return null;
          if (state === 'unknown') return { type: 'containment_undetermined' };
          if (state === 'inside') {
            return { type: 'coplanar_overlap', sameSidePairs, focusPoint: c,
              detailNote: 'a triangle centroid lies inside the opposing solid' };
          }
        }
      }

      // 2) Aligned/coincident boxes (e.g., identical copies or axis-shifted overlapping boxes)
      // can share boundary planes with zero strictly interior vertices. Check overlap interior point
      // and same-side coplanar face overlap.
      if (overlapVol > 1e-12) {
        const cInA = pointStateInSolid(overlapCenter[0], overlapCenter[1], overlapCenter[2], shellA, tracker);
        const cInB = pointStateInSolid(overlapCenter[0], overlapCenter[1], overlapCenter[2], shellB, tracker);
        if (tracker.exhausted) return null;
        if (cInA === 'inside' && cInB === 'inside') {
          return {
            type: 'coplanar_overlap',
            sameSidePairs,
            focusPoint: overlapCenter,
            detailNote: sameSidePairs > 0
              ? 'coincident / coplanar volumetric overlap (shared interior volume & same-facing boundary)'
              : 'shared interior volume overlap (aligned solids)',
          };
        }
      }
      if (sameSidePairs > 0) {
        return {
          type: 'coplanar_overlap',
          sameSidePairs,
          focusPoint: overlapCenter,
          detailNote: `${sameSidePairs} same-facing coplanar overlapping triangle pair(s)`,
        };
      }
      return null;
    }

    if (sameSidePairs > 0) {
      return {
        type: 'coplanar_overlap',
        sameSidePairs,
        focusPoint: overlapCenter,
        detailNote: `${sameSidePairs} same-facing coplanar overlapping triangle pair(s) on open/non-solid mesh`,
      };
    }

    return overlapVol > 1e-12 ? { type: 'containment_undetermined' } : null;
  }

  /* ------------------------------------------------------------------ */
  /* 6. Main Inspection Pipeline                                        */
  /* ------------------------------------------------------------------ */

  function vertexLabel(mm) {
    return `Deepest sampled vertex: ${mm < 0.05 ? '<0.1' : mm.toFixed(1)} mm inside`;
  }

  function round(v, digits) {
    const p = Math.pow(10, digits);
    return Math.round(v * p) / p;
  }

  function inspectBuffer(arrayBuffer, filename, options) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const budget = Object.assign({}, DEFAULT_BUDGET, options || {});
    const parsed = parseGltfContainer(arrayBuffer, filename || 'model.glb', budget);
    return inspectParsed(parsed, filename, budget, t0);
  }

  async function inspectForPreview(bytes, filename, options, decode) {
    const t0 = performance.now();
    const budget = Object.assign({}, DEFAULT_BUDGET, options || {});
    const parsed = parseGltfContainer(bytes, filename, budget);
    let preview;
    if (parsed.compressed && parsed.declaredStats.declaredTris <= budget.maxDecodeTris) {
      try {
        preview = await decode(parsed);
        parsed.compressed = false;
      } catch (err) {
        throw makeError('INVALID_DRACO', 'Cannot decode Draco geometry. ' + err.message);
      }
    }
    const result = inspectParsed(parsed, filename, budget, t0);
    if (preview) {
      result.compression = 'Draco';
      result.preview = preview;
    }
    return result;
  }

  function inspectParsed(parsed, filename, budget, t0) {
    const decl = parsed.declaredStats;

    // Pre-decode triangle safety cap: refuse to expand >500k triangles into JS Float64 arrays
    if (decl.declaredTris > budget.maxDecodeTris) {
      const elapsedMs = round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0, 1);
      const reason = `Model declares ${decl.declaredTris.toLocaleString()} triangles across ${decl.declaredMeshNodes} mesh node(s), exceeding the ${budget.maxDecodeTris.toLocaleString()}-triangle browser decode safety cap. ${CLI_NOTE}`;
      return {
        engine: 'calverk-mesh-check-browser-1.2.0',
        file: filename || 'model.glb',
        format: parsed.format,
        fileBytes: parsed.byteLength,
        generator: (parsed.doc.asset && parsed.doc.asset.generator) || 'Unknown',
        status: 'HELD',
        elapsedMs,
        summary: {
          parts: decl.declaredMeshNodes,
          shells: null,
          totalNodes: (parsed.doc.nodes || []).length,
          emptyNodes: 0,
          vertices: decl.declaredVerts,
          weldedVertices: null,
          triangles: decl.declaredTris,
          materials: (parsed.doc.materials || []).length,
          watertightParts: null,
          openParts: null,
          degenerateFaces: null,
          nanInfVertices: null,
          bboxM: null,
          sizeM: null,
          sizeMm: null,
          scaleAssessment: { status: 'unverified', hint: 'Decode skipped due to triangle safety cap.' },
        },
        counts: { errors: 0, warnings: 0, held: 1 },
        thresholds: {
          supportToleranceMm: SUPPORT_TOL_M * 1000,
          contactBandMm: CONTACT_EPS * 1000,
          maxFullTris: budget.maxFullTris,
          maxDecodeTris: budget.maxDecodeTris,
        },
        budgetGuard: {
          triggered: true,
          stage: 'pre_decode',
          reason,
          maxFullTris: budget.maxFullTris,
          maxDecodeTris: budget.maxDecodeTris,
          triTestsUsed: 0,
        },
        issues: [],
        heldItems: [{ code: 'pre_decode_budget_exceeded', title: 'Geometry decode held by browser triangle cap', detail: reason }],
        parts: [],
      };
    }

    if (parsed.compressed) {
      throw makeError('DRACO_WORKER_REQUIRED', 'Draco requires a local HTTP or HTTPS worker. Serve the site over localhost and retry.');
    }
    const scene = extractSceneParts(parsed);
    if (scene.parts.length === 0) {
      throw makeError('EMPTY_SCENE', 'Scene contains no triangle meshes to inspect.');
    }

    let totalTris = 0;
    let totalRawVerts = 0;
    let totalWeldedVerts = 0;
    let totalDegenerate = 0;
    let totalNanInf = 0;
    let openPartsCount = 0;
    let watertightPartsCount = 0;

    let sMinX = Infinity, sMinY = Infinity, sMinZ = Infinity;
    let sMaxX = -Infinity, sMaxY = -Infinity, sMaxZ = -Infinity;

    const allShells = [];
    for (const p of scene.parts) {
      analyzePartAndShells(p);
      totalTris += p.triCount;
      totalRawVerts += p.vertexCount;
      totalWeldedVerts += p.weldedVertexCount;
      totalDegenerate += p.degenerateCount;
      totalNanInf += p.nanInfCount;
      if (p.watertight) watertightPartsCount++;
      else openPartsCount++;

      if (p.triCount > 0 && Number.isFinite(p.box[0])) {
        if (p.box[0] < sMinX) sMinX = p.box[0];
        if (p.box[1] < sMinY) sMinY = p.box[1];
        if (p.box[2] < sMinZ) sMinZ = p.box[2];
        if (p.box[3] > sMaxX) sMaxX = p.box[3];
        if (p.box[4] > sMaxY) sMaxY = p.box[4];
        if (p.box[5] > sMaxZ) sMaxZ = p.box[5];
      }
      if (!p.skipPairs) for (const sh of p.shells) allShells.push(sh);
    }

    const sizeM = [
      Number.isFinite(sMaxX - sMinX) ? sMaxX - sMinX : 0,
      Number.isFinite(sMaxY - sMinY) ? sMaxY - sMinY : 0,
      Number.isFinite(sMaxZ - sMinZ) ? sMaxZ - sMinZ : 0,
    ];
    const maxDimM = Math.max(sizeM[0], sizeM[1], sizeM[2]);
    const scaleAssessment =
      maxDimM > 500
        ? { status: 'extreme_large', hint: 'Likely exported in millimetres as metres (1000× oversized).' }
        : maxDimM > 0 && maxDimM < 0.005
          ? { status: 'extreme_small', hint: 'Smaller than 5 mm — check unit scale (metres vs millimetres).' }
          : { status: 'normal', hint: 'Within expected glTF metre scale.' };

    const issues = [];
    const heldItems = [];
    let nextIssueId = 1;
    const addIssue = (item) => {
      issues.push(Object.assign({ id: `CHK-${String(nextIssueId++).padStart(2, '0')}` }, item));
    };

    // Document-level honesty boundaries (external images, unsupported primitives, skins/morphs)
    if (parsed.externalImageUris.length > 0) {
      heldItems.push({
        code: 'external_texture_uri_blocked',
        title: `Blocked ${parsed.externalImageUris.length} external image URI(s) for offline privacy`,
        detail: `External image references (${parsed.externalImageUris.slice(0, 3).join(', ')}) are never fetched in zero-upload mode. Geometry checks used embedded mesh data only.`,
        count: parsed.externalImageUris.length,
      });
    }
    if (scene.unsupportedPrimitives.length > 0) {
      heldItems.push({
        code: 'unsupported_primitive_mode',
        title: `${scene.unsupportedPrimitives.length} non-triangle primitive(s) skipped`,
        detail: `Point/line or non-indexed-POSITION primitives (e.g. ${scene.unsupportedPrimitives.slice(0, 3).map((x) => `${x.part} mode=${x.mode}`).join(', ')}) are outside triangle-mesh coverage.`,
        count: scene.unsupportedPrimitives.length,
      });
    }
    if (decl.hasSkins || decl.hasMorphTargets) {
      heldItems.push({
        code: 'deformation_skipped',
        title: 'Incomplete assembly checks',
        detail: 'Skinned/morphed nodes skipped; joint matrices and morph weights are not evaluated.',
      });
    }
    if (decl.hasAnimations) {
      heldItems.push({
        code: 'animation_skipped',
        title: 'Animation skipped',
        detail: 'Animation channels are not evaluated.',
      });
    }

    // A. Scale warning
    if (scaleAssessment.status !== 'normal') {
      addIssue({
        code: 'scale_anomaly',
        category: 'Scale',
        severity: 'warning',
        title: `Unusual physical dimensions (${round(sizeM[0], 3)} × ${round(sizeM[1], 3)} × ${round(sizeM[2], 3)} m)`,
        detail: scaleAssessment.hint,
        parts: [],
        partNodeIndices: [],
        metrics: { size_m: sizeM.map((v) => round(v, 4)) },
      });
    }

    // B. Per-part & per-shell health, NaN/Inf, degenerate, negative scale, inward shells
    for (const p of scene.parts) {
      if (p.nanInfCount > 0) {
        addIssue({
          code: 'nan_inf_vertices',
          category: 'Geometry',
          severity: 'error',
          title: `NaN / Inf vertices in ${p.name}`,
          detail: `${p.nanInfCount} non-finite vertex coordinate(s) break bounding boxes and rendering.`,
          parts: [p.name],
          partNodeIndices: [p.nodeIndex],
          focusPoint: p.center,
          metrics: { count: p.nanInfCount },
        });
      }
      if (p.det === 0) {
        heldItems.push({ code: 'singular_transform', title: `Singular transform on ${p.name}`,
          detail: 'Zero determinant. Check the scale before testing fit.' });
      }
      if (p.degenerateCount > 0) {
        heldItems.push({ code: 'degenerate_geometry', title: `Degenerate geometry on ${p.name}`,
          detail: 'Zero-area or sliver faces prevent a complete check.' });
        addIssue({
          code: 'degenerate_faces',
          category: 'Topology',
          severity: 'warning',
          title: `Degenerate triangles in ${p.name}`,
          detail: `${p.degenerateCount} zero-area or sliver triangle(s) detected (||normal|| ≤ edge² × 1e-12).`,
          parts: [p.name],
          partNodeIndices: [p.nodeIndex],
          focusPoint: p.center,
          metrics: { count: p.degenerateCount },
        });
      }
      if (p.duplicateFaces > 0) {
        addIssue({
          code: 'duplicate_faces',
          category: 'Clipping',
          severity: 'error',
          title: `Coincident / duplicate faces in ${p.name}`,
          detail: `${p.duplicateFaces} duplicate triangle(s) share identical welded vertices within the same node (coincident overlapping geometry or duplicated mesh shell).`,
          parts: [p.name],
          partNodeIndices: [p.nodeIndex],
          focusPoint: p.center,
          metrics: { duplicate_faces: p.duplicateFaces },
        });
      }
      if (p.nonManifoldEdges > 0) {
        heldItems.push({
          code: 'nonmanifold_topology',
          title: `Non-manifold topology on ${p.name}`,
          detail: `${p.nonManifoldEdges} edge(s) are shared by more than two triangles; connected shell decomposition and solid containment cannot be certified for this node.`,
          part: p.name,
          count: p.nonManifoldEdges,
        });
      }
      if (p.mirrored) {
        const det = Math.abs(p.det) < 1e-3 ? p.det.toExponential(2) : round(p.det, 4);
        addIssue({
          code: 'negative_scale',
          category: 'Transform',
          severity: 'warning',
          title: `Mirrored transform on ${p.name} (det = ${det})`,
          shortLabel: `${p.name} · mirrored transform (det = ${det})`,
          detail: 'Mirrored transform (det < 0). Valid glTF; compliant renderers reverse winding. Some DCC, physics or baking pipelines do not.',
          parts: [p.name],
          partNodeIndices: [p.nodeIndex],
          focusPoint: p.center,
          metrics: {
            determinant: p.det,
            raw_signed_volume_m3: round(p.rawSignedVolume, 6),
          },
        });
      } else {
        // Inspect every connected shell independently so a positive shell cannot mask an inverted shell in the same node
        for (const sh of p.shells) {
          if (sh.invertedInward) {
            addIssue({
              code: 'inverted_normals',
              category: 'Normals',
              severity: 'error',
              title: `Inverted normals on ${sh.name}`,
              shortLabel: `${sh.name} · inverted normals`,
              fixHint: 'Recalculate normals outward (Shift+N in Blender Edit Mode).',
              detail: `Closed shell has inward winding (signed volume ${round(sh.rawSignedVolume * 1e6, 2)} cm³). Fix: Recalculate normals outward (Shift+N in Blender).`,
              parts: [p.name],
              partNodeIndices: [p.nodeIndex],
              focusPoint: sh.center,
              metrics: {
                shell: sh.name,
                signed_volume_m3: round(sh.rawSignedVolume, 6),
              },
            });
          } else if (sh.inconsistentWindingEdges > 0) {
            addIssue({
              code: 'inconsistent_winding',
              category: 'Normals',
              severity: 'error',
              title: `Inconsistent face orientation in ${sh.name}`,
              shortLabel: `${sh.name} · ${sh.inconsistentWindingEdges} flipped edge(s)`,
              fixHint: 'Merge duplicate vertices and recalculate normals consistently.',
              detail: `${sh.inconsistentWindingEdges} shared edge(s) have conflicting face orientation. Fix: Merge by distance and recalculate normals.`,
              parts: [p.name],
              partNodeIndices: [p.nodeIndex],
              focusPoint: sh.center,
              metrics: { winding_edges: sh.inconsistentWindingEdges },
            });
          }
        }
      }

      if (p.triCount > budget.highPolyPartTris) {
        addIssue({
          code: 'high_poly_part',
          category: 'Budget',
          severity: 'warning',
          title: `High triangle count on ${p.name} (${p.triCount.toLocaleString()} tris)`,
          detail: `Exceeds ${budget.highPolyPartTris.toLocaleString()} triangles on a single mesh node.`,
          parts: [p.name],
          partNodeIndices: [p.nodeIndex],
          focusPoint: p.center,
          metrics: { triangles: p.triCount },
        });
      }
    }

    if (scene.emptyNodes.length > 0) {
      addIssue({
        code: 'empty_nodes',
        category: 'Scene',
        severity: 'warning',
        title: `${scene.emptyNodes.length} empty scene node(s) without geometry`,
        detail: `Nodes with no mesh or mesh descendants: ${scene.emptyNodes.slice(0, 5).join(', ')}${scene.emptyNodes.length > 5 ? '…' : ''}.`,
        parts: [],
        partNodeIndices: [],
        metrics: { count: scene.emptyNodes.length },
      });
    }

    // C. Budget Guard before full BVH shell-to-shell assembly checks
    const budgetGuard = {
      triggered: false,
      stage: null,
      reason: null,
      maxFullTris: budget.maxFullTris,
      maxDecodeTris: budget.maxDecodeTris,
      triTestsUsed: 0,
    };

    const validShells = allShells.filter((sh) => sh.triCount > 0 && Number.isFinite(sh.box[0]));

    if (totalTris > budget.maxFullTris) {
      budgetGuard.triggered = true;
      budgetGuard.stage = 'full_bvh';
      budgetGuard.reason = `Model has ${totalTris.toLocaleString()} triangles (browser full-BVH limit: ${budget.maxFullTris.toLocaleString()}). Basic health, scale, topology and transform checks completed; pairwise floating/clipping BVH was skipped. ${CLI_NOTE}`;
      heldItems.push({
        code: 'budget_guard_exceeded',
        title: 'Pairwise BVH assembly checks skipped due to triangle budget',
        detail: budgetGuard.reason,
      });
    } else if (validShells.length >= 2) {
      const tracker = { triTests: 0, maxTriTests: budget.maxTriPairTests, exhausted: false };
      const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

      const n = validShells.length;
      const adj = Array.from({ length: n }, () => []);
      const openOverlapPairs = [];

      for (let i = 0; i < n; i++) {
        const sA = validShells[i];
        for (let j = i + 1; j < n; j++) {
          if (tracker.exhausted || nowMs() > budget.maxTimeMs) {
            tracker.exhausted = true;
            break;
          }
          const sB = validShells[j];
          const bGap = boxGap(sA.box, sB.box);
          if (bGap > SUPPORT_TOL_M + EPS) continue;

          let linked = false;
          if (bGap <= CONTACT_EPS) {
            const intRes = detectShellInterference(sA, sB, tracker);
            if (intRes) {
              const pairParts = sA.partName === sB.partName ? [sA.partName] : [sA.partName, sB.partName];
              const pairNodeIds = sA.nodeIndex === sB.nodeIndex ? [sA.nodeIndex] : [sA.nodeIndex, sB.nodeIndex];

              if (intRes.type === 'crossing') {
                linked = true;
                adj[i].push(j);
                adj[j].push(i);
                const measurement = intRes.sampleMm == null
                  ? 'Surfaces cross; depth not computed' : vertexLabel(intRes.sampleMm);
                const pairStr = intRes.crossingCapped ? `${intRes.crossingPairs}+` : String(intRes.crossingPairs);
                const faceStr = `${intRes.hitTrisA + intRes.hitTrisB}${intRes.crossingCapped ? '+' : ''}`;
                addIssue({
                  code: 'mesh_clipping',
                  category: 'Clipping',
                  severity: 'error',
                  title: `Mesh clipping: ${sA.name} ↔ ${sB.name}`,
                  shortLabel: `${sA.name} ↔ ${sB.name} · ${measurement}`,
                  detail: `${measurement}. ${pairStr} intersecting triangle pair(s) across ${faceStr} faces.`,
                  parts: pairParts,
                  partNodeIndices: pairNodeIds,
                  focusPoint: intRes.focusPoint,
                  metrics: {
                    sampled_vertex_mm: intRes.sampleMm ?? null,
                    crossing_pairs: intRes.crossingPairs,
                    crossing_capped: Boolean(intRes.crossingCapped),
                    hit_faces_a: intRes.hitTrisA,
                    hit_faces_b: intRes.hitTrisB,
                    depth_method: intRes.depthMethod,
                  },
                });
              } else if (intRes.type === 'coplanar_overlap') {
                linked = true;
                adj[i].push(j);
                adj[j].push(i);
                const measurement = intRes.sampleMm == null
                  ? 'Overlap detected; depth not computed' : vertexLabel(intRes.sampleMm);
                addIssue({
                  code: 'mesh_clipping',
                  category: 'Clipping',
                  severity: 'error',
                  title: `Volumetric / coplanar overlap: ${sA.name} ↔ ${sB.name}`,
                  shortLabel: `${sA.name} ↔ ${sB.name} · ${measurement}`,
                  detail: `${measurement} (${intRes.detailNote}).`,
                  parts: pairParts,
                  partNodeIndices: pairNodeIds,
                  focusPoint: intRes.focusPoint,
                  metrics: {
                    sampled_vertex_mm: intRes.sampleMm ?? null,
                    same_side_pairs: intRes.sameSidePairs || 0,
                    depth_method: intRes.sampleMm == null ? 'coplanar_volume_overlap' : 'interior_vertex_distance',
                  },
                });
              } else if (intRes.type === 'embedded') {
                linked = true;
                adj[i].push(j);
                adj[j].push(i);
                addIssue({
                  code: 'embedded_part',
                  category: 'Clipping',
                  severity: 'error',
                  title: `Embedded shell: ${intRes.inner} inside ${intRes.outer}`,
                  detail: `Closed shell ${intRes.inner} lies completely inside ${intRes.outer} without crossing the outer surface.`,
                  parts: pairParts,
                  partNodeIndices: pairNodeIds,
                  focusPoint: intRes.focusPoint,
                  metrics: {},
                });
              } else if (intRes.type === 'containment_undetermined') {
                openOverlapPairs.push([sA.name, sB.name]);
              }
            }
          }

          if (tracker.exhausted) break;
          if (!linked) {
            const distRes = measureShellDistance(sA, sB, SUPPORT_TOL_M, tracker);
            if (distRes && distRes.dist <= SUPPORT_TOL_M + EPS) {
              adj[i].push(j);
              adj[j].push(i);
            }
          }
        }
        if (tracker.exhausted) break;
      }

      if (openOverlapPairs.length > 0) {
        heldItems.push({
          code: 'containment_undetermined',
          title: `Containment unverified on ${openOverlapPairs.length} overlap pair(s)`,
          detail: `No transverse triangle crossing detected, but full enclosure could not be determined (e.g. ${openOverlapPairs.slice(0, 3).map((x) => `${x[0]} ↔ ${x[1]}`).join(', ')}).`,
          count: openOverlapPairs.length,
        });
      }

      // Excluded meshes cannot set the reference floor or provide support.
      const floorY = validShells.reduce((y, sh) => Math.min(y, sh.box[1]), Infinity);
      const supported = new Uint8Array(n);
      const queue = [];
      for (let i = 0; i < n; i++) {
        if (validShells[i].box[1] - floorY <= SUPPORT_TOL_M + EPS) {
          supported[i] = 1;
          queue.push(i);
        }
      }
      for (let head = 0; head < queue.length; head++) {
        const u = queue[head];
        for (const v of adj[u]) {
          if (!supported[v]) {
            supported[v] = 1;
            queue.push(v);
          }
        }
      }

      // Measure exact minimum gap to supported structure for every disconnected shell
      for (let i = 0; i < n; i++) {
        if (supported[i]) continue;
        if (tracker.exhausted || nowMs() > budget.maxTimeMs) {
          tracker.exhausted = true;
          break;
        }
        const sh = validShells[i];
        let bestDist = sh.box[1] - floorY;
        let bestTarget = 'Reference Floor Plane';
        let bestTargetNodeIndex = null;
        let bestWitnessA = [sh.center[0], sh.box[1], sh.center[2]];
        let bestWitnessB = [sh.center[0], floorY, sh.center[2]];

        const cands = [];
        for (let j = 0; j < n; j++) {
          if (!supported[j]) continue;
          const g = boxGap(sh.box, validShells[j].box);
          if (g < bestDist) cands.push([j, g]);
        }
        cands.sort((a, b) => a[1] - b[1]);

        for (let c = 0; c < cands.length; c++) {
          const [j, g] = cands[c];
          if (g >= bestDist) break;
          const res = measureShellDistance(sh, validShells[j], bestDist, tracker);
          if (res && res.dist < bestDist) {
            bestDist = res.dist;
            bestTarget = validShells[j].name;
            bestTargetNodeIndex = validShells[j].nodeIndex;
            bestWitnessA = res.p;
            bestWitnessB = res.q;
          }
          if (tracker.exhausted) break;
        }

        if (tracker.exhausted) break;
        if (bestDist > SUPPORT_TOL_M + EPS) {
          const gapMm = round(bestDist * 1000, 1);
          addIssue({
            code: 'floating_part',
            category: 'Floating',
            severity: 'error',
            title: `Floating part: ${sh.name} (${gapMm.toFixed(1)} mm gap)`,
            shortLabel: `${sh.name} · ${gapMm.toFixed(1)} mm floating gap`,
            detail: `Disconnected from supported structure. Minimum surface gap is ${gapMm.toFixed(1)} mm from ${bestTarget} (tolerance: ${(SUPPORT_TOL_M * 1000).toFixed(1)} mm).`,
            parts: [sh.partName],
            partNodeIndices: [sh.nodeIndex],
            relatedPart: bestTarget,
            relatedNodeIndex: bestTargetNodeIndex,
            focusPoint: sh.center,
            witness: [bestWitnessA, bestWitnessB],
            metrics: {
              gap_mm: gapMm,
              nearest_support: bestTarget,
            },
          });
        }
      }

      budgetGuard.triTestsUsed = tracker.triTests;
      if (tracker.exhausted) {
        budgetGuard.triggered = true;
        budgetGuard.stage = 'pairwise_bvh';
        budgetGuard.reason = `Model complexity exceeded the browser's safe check limit (${tracker.triTests.toLocaleString()} triangle and point tests completed). ${CLI_NOTE}`;
        heldItems.push({
          code: 'budget_guard_partial',
          title: 'Partial check — browser complexity limit reached',
          detail: budgetGuard.reason,
        });
      }
    }

    if (openPartsCount > 0) {
      heldItems.push({
        code: 'open_meshes_present',
        title: `${openPartsCount} of ${scene.parts.length} parts are not watertight`,
        detail: 'Containment cannot be certified for open or non-manifold parts.',
        count: openPartsCount,
      });
    }

    issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));

    const errorCount = issues.filter((x) => x.severity === 'error').length;
    const warningCount = issues.filter((x) => x.severity === 'warning').length;
    const status = errorCount > 0 ? 'FAIL' : (heldItems.length > 0 || budgetGuard.triggered ? 'HELD' : 'PASS');
    const elapsedMs = round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0, 1);

    return {
      engine: 'calverk-mesh-check-browser-1.2.0',
      file: filename || 'model.glb',
      format: parsed.format,
      fileBytes: parsed.byteLength,
      generator: scene.generator,
      status,
      elapsedMs,
      summary: {
        parts: scene.parts.length,
        shells: allShells.length,
        totalNodes: scene.totalNodes,
        emptyNodes: scene.emptyNodes.length,
        vertices: totalRawVerts,
        weldedVertices: totalWeldedVerts,
        triangles: totalTris,
        materials: scene.materialCount,
        watertightParts: watertightPartsCount,
        openParts: openPartsCount,
        degenerateFaces: totalDegenerate,
        nanInfVertices: totalNanInf,
        bboxM: [
          [round(sMinX, 4), round(sMinY, 4), round(sMinZ, 4)],
          [round(sMaxX, 4), round(sMaxY, 4), round(sMaxZ, 4)],
        ],
        sizeM: sizeM.map((v) => round(v, 4)),
        sizeMm: sizeM.map((v) => round(v * 1000, 1)),
        scaleAssessment,
      },
      counts: {
        errors: errorCount,
        warnings: warningCount,
        held: heldItems.length,
      },
      thresholds: {
        supportToleranceMm: SUPPORT_TOL_M * 1000,
        contactBandMm: CONTACT_EPS * 1000,
        maxFullTris: budget.maxFullTris,
        maxDecodeTris: budget.maxDecodeTris,
      },
      assumptions: {
        groundPlane: 'Lowest eligible shell, +Y up',
        supportConnectivity: '2.0 mm surface contact graph across connected shells',
        sampling: 'Distance from sampled interior vertices to the opposing surface, when available',
      },
      budgetGuard,
      issues,
      heldItems,
      parts: scene.parts.map((p) => ({
        name: p.name,
        rawName: p.rawName,
        nodeIndex: p.nodeIndex,
        shells: p.shells.length,
        triangles: p.triCount,
        vertices: p.vertexCount,
        watertight: p.watertight,
        mirrored: p.mirrored,
        determinant: p.det,
        boundaryEdges: p.boundaryEdges,
        nonManifoldEdges: p.nonManifoldEdges,
        inconsistentWindingEdges: p.inconsistentWindingEdges,
        degenerateFaces: p.degenerateCount,
        signedVolumeM3: round(p.rawSignedVolume, 6),
        bboxM: p.box.map((v) => round(v, 4)),
        center: p.center.map((v) => round(v, 4)),
      })),
    };
  }

  function formatMarkdownReport(report) {
    const s = report.summary;
    const pre = report.budgetGuard?.stage === 'pre_decode';
    const status = report.status === 'HELD' ? 'PARTIAL' : report.status;
    // File and node names are untrusted. Keep them from breaking out of code
    // spans or creating links, mentions or HTML when pasted into a PR.
    function literal(value) {
      const text = String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
      const fence = '`'.repeat(1 + (text.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length), 0));
      return fence + ' ' + text + ' ' + fence;
    }
    const lines = [
      '# Mesh check · ' + status,
      '',
      '- File: ' + literal(report.file) + ' · ' + report.fileBytes.toLocaleString() + ' bytes' +
        (report.compression ? ' · Draco' : ''),
      '- Parts: ' + s.parts + (pre ? ' (unverified)' : ' (' + s.watertightParts + ' closed)') +
        ' · Triangles: ' + s.triangles.toLocaleString() + (pre ? ' (declared)' : ''),
      '- Dimensions: ' + (pre || !s.sizeM ? 'Unverified' : s.sizeM.map(x=>x.toFixed(2)).join(' × ') + ' m') +
        ' · Check time: ' + report.elapsedMs.toFixed(1) + ' ms',
      '- Errors: ' + report.counts.errors + ' · Warnings: ' + report.counts.warnings +
        (report.counts.held ? ' · Partial checks: ' + report.counts.held : ''),
      '', '## Findings', ''
    ];
    if (!report.issues.length) {
      lines.push(status === 'PASS' ? 'No defects detected.' : 'No defects detected in the completed checks.');
    }
    for (const item of report.issues) {
      lines.push('- **' + item.severity.toUpperCase() + ' · ' + item.category + '** ' + literal(item.title));
      const parts = [...(item.parts || []), item.relatedPart].filter(Boolean);
      if (parts.some(name => !item.title.includes(name) && !item.detail.includes(name))) {
        lines.push('  - Parts: ' + parts.map(literal).join(', '));
      }
      lines.push('  - ' + literal(item.detail));
    }
    if (report.heldItems?.length) {
      lines.push('', '## Partial check limits', '');
      for (const h of report.heldItems) lines.push('- ' + literal(h.title + ' — ' + h.detail));
    }
    lines.push('', '---', '', 'Heuristic screen (+Y up, support inferred from lowest eligible point). Checked locally with https://calverk.com/mesh-check/', '');
    return lines.join('\n');
  }

  // Non-blocking browser runner using true Blob Worker with hard timeout guard
  // A classic same-origin worker resolves the two decoder files relative to this script.
  let _cachedWorkerUrl = typeof document !== 'undefined' && /^https?:$/.test(location.protocol)
    ? document.currentScript?.src : null;
  function runAsync(arrayBuffer, filename, options) {
    const budget = Object.assign({}, DEFAULT_BUDGET, options || {});
    return new Promise((resolve, reject) => {
      if (
        typeof selfFactory === 'function' &&
        typeof Worker !== 'undefined' &&
        typeof Blob !== 'undefined' &&
        typeof URL !== 'undefined'
      ) {
        try {
          if (!_cachedWorkerUrl) {
            const factorySrc = selfFactory.toString();
            const workerSrc = `'use strict';
var __factory = ${factorySrc};
var __api = __factory(__factory);
self.onmessage = function(ev) {
  var msg = ev.data || {};
  try {
    var result = __api.inspectBuffer(msg.buffer, msg.filename || 'model.glb', msg.options || {});
    result.executionMode = 'web_worker';
    self.postMessage({ id: msg.id, ok: true, result: result });
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: err && err.message ? err.message : String(err), code: err && err.code ? err.code : 'PARSE_ERROR' });
  }
};`;
            _cachedWorkerUrl = URL.createObjectURL(new Blob([workerSrc], { type: 'application/javascript' }));
          }
          const worker = new Worker(_cachedWorkerUrl);
          const id = Math.random().toString(36).slice(2);
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            worker.terminate();
            reject(makeError('WORKER_TIMEOUT', `Browser geometry check timed out after ${budget.workerTimeoutMs} ms. ${CLI_NOTE}`));
          }, budget.workerTimeoutMs);

          worker.onmessage = function (ev) {
            const data = ev.data || {};
            if (data.id !== id || settled) return;
            settled = true;
            clearTimeout(timer);
            worker.terminate();
            if (data.ok) resolve(data.result);
            else reject(makeError(data.code || 'ENGINE_ERROR', data.error || 'Inspection failed.'));
          };
          worker.onerror = function () {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            worker.terminate();
            setTimeout(() => {
              try {
                const res = inspectBuffer(arrayBuffer, filename, options);
                res.executionMode = 'main_thread_fallback';
                resolve(res);
              } catch (e) {
                reject(e);
              }
            }, 0);
          };
          const copy = arrayBuffer.slice(0);
          worker.postMessage({ id, buffer: copy, filename, options }, [copy]);
          return;
        } catch (_err) {
          // Fall through to async fallback
        }
      }
      setTimeout(() => {
        try {
          const res = inspectBuffer(arrayBuffer, filename, options);
          res.executionMode = 'main_thread_fallback';
          resolve(res);
        } catch (e) {
          reject(e);
        }
      }, 0);
    });
  }

  return {
    inspectBuffer,
    inspectForPreview,
    runAsync,
    formatMarkdownReport,
    DEFAULT_BUDGET,
  };
});
