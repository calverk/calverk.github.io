'use strict';
// Worker only. Materialize compressed primitives once, preserving the scene graph,
// materials and ordinary primitives for both the BVH and the Three.js preview.
async function unpackDraco(parsed, limit, loadModule) {
  const key = 'KHR_draco_mesh_compression';
  const { doc, buffers } = parsed;
  const check = (ok, reason) => {
    if (!ok) throw new Error('Draco GLB: ' + reason);
  };
  check(parsed.format === 'glb' && buffers[0] && !doc.buffers[0].uri,
    'use a self-contained GLB with an embedded binary chunk.');
  const align = n => Math.ceil(n / 4) * 4;
  const chunks = [[0, buffers[0]]];
  let length = align(buffers[0].length);
  let faces = 0;
  const types = {5120:'DT_INT8',5121:'DT_UINT8',5122:'DT_INT16',5123:'DT_UINT16',5125:'DT_UINT32',5126:'DT_FLOAT32'};
  const sizes = {5120:1,5121:1,5122:2,5123:2,5125:4,5126:4};
  const components = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
  const d = await loadModule();
  const decoder = new d.Decoder();

  // Use fresh accessors so a fallback or shared accessor remains intact.
  function append(meta, size, fill) {
    check(size > 0 && length + align(size) <= limit.maxFileBytes, 'expanded geometry exceeds the browser limit.');
    const ptr = d._malloc(size);
    check(ptr, 'insufficient memory.');
    try {
      check(fill(ptr) !== false, 'could not read mesh data.');
      chunks.push([length, d.HEAPU8.slice(ptr, ptr + size)]);
    } finally {
      d._free(ptr);
    }
    const bufferView = doc.bufferViews.push({buffer:0,byteOffset:length,byteLength:size}) - 1;
    length += align(size);
    return doc.accessors.push({...meta, bufferView, byteOffset:0}) - 1;
  }

  function decode(p, ext) {
    check((p.mode ?? 4) === 4 && Number.isInteger(p.indices), 'only indexed triangle lists are supported.');
    const view = doc.bufferViews[ext.bufferView];
    const source = buffers[view?.buffer];
    const offset = view?.byteOffset ?? 0;
    const size = view?.byteLength;
    check(source && Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) &&
      size >= 11 && offset + size <= source.length, 'invalid compressed buffer range.');
    const data = new Int8Array(source.buffer, source.byteOffset + offset, size);
    check(String.fromCharCode(...data.subarray(0,5)) === 'DRACO' &&
      decoder.GetEncodedGeometryType(data) === d.TRIANGULAR_MESH, 'damaged stream or unsupported geometry.');
    const pos = doc.accessors[p.attributes?.POSITION];
    const idx = doc.accessors[p.indices];
    check(pos?.type === 'VEC3' && pos.componentType === 5126 && Number.isInteger(ext.attributes?.POSITION)
      && idx?.type === 'SCALAR' && [5121,5123,5125].includes(idx.componentType) && !idx.sparse,
      'invalid position or triangle metadata.');
    check(pos.count > 0 && pos.count <= limit.maxDecodeTris * 3 &&
      idx.count > 0 && (faces += idx.count / 3) <= limit.maxDecodeTris, 'geometry exceeds the decode limit.');
    const mesh = new d.Mesh();
    try {
      const status = decoder.DecodeArrayToMesh(data, data.byteLength, mesh);
      check(status.ok() && mesh.ptr, 'damaged mesh data. Re-export the GLB and try again.');
      check(mesh.num_points() === pos.count && mesh.num_faces() * 3 === idx.count,
        'decoded vertex or triangle count differs from the declared count.');
      for (const [semantic, uniqueId] of Object.entries(ext.attributes)) {
        const a = doc.accessors[p.attributes[semantic]];
        check(Number.isInteger(uniqueId) && uniqueId >= 0 && a && !a.sparse && a.count === pos.count &&
          Object.hasOwn(types,a.componentType) && Object.hasOwn(components,a.type), 'invalid vertex attribute.');
        const attr = decoder.GetAttributeByUniqueId(mesh, uniqueId);
        check(attr?.ptr && attr.num_components() === components[a.type], 'missing or incompatible vertex attribute.');
        const bytes = a.count * components[a.type] * sizes[a.componentType];
        p.attributes[semantic] = append(a, bytes, ptr =>
          decoder.GetAttributeDataArrayForAllPoints(mesh, attr, d[types[a.componentType]], bytes, ptr));
      }
      const bytes = idx.count * 4;
      p.indices = append({...idx,componentType:5125},bytes,ptr => decoder.GetTrianglesUInt32Array(mesh,bytes,ptr));
      delete p.extensions[key];
    } finally {
      d.destroy(mesh);
    }
  }

  try {
    for (const mesh of doc.meshes) for (const p of mesh.primitives) {
      if (p.extensions?.[key]) decode(p,p.extensions[key]);
    }
  } finally {
    d.destroy(decoder);
  }
  for (const name of ['extensionsRequired','extensionsUsed']) {
    if (doc[name]) doc[name] = doc[name].filter(ext => ext !== key);
  }
  doc.buffers[0].byteLength = length;
  const json = new TextEncoder().encode(JSON.stringify(doc));
  const n = align(json.length);
  const glb = new Uint8Array(28 + n + length);
  const header = new DataView(glb.buffer);
  [0x46546c67,2,glb.length,n,0x4e4f534a].forEach((v,i) => header.setUint32(i*4,v,true));
  glb.set(json,20);
  glb.fill(32,20+json.length,20+n);
  header.setUint32(20+n,length,true);
  header.setUint32(24+n,0x004e4942,true);
  buffers[0] = glb.subarray(28+n);
  for (const [offset,chunk] of chunks) buffers[0].set(chunk,offset);
  return glb.buffer;
}

async function loadBundledDecoder() {
  importScripts('draco/draco_decoder_gltf.js');
  const response = await fetch('draco/draco_decoder_gltf.wasm', {mode:'same-origin',redirect:'error'});
  if (!response.ok) throw new Error('Local Draco decoder is unavailable.');
  return DracoDecoderModule({wasmBinary:await response.arrayBuffer()});
}
if (typeof module !== 'undefined') module.exports = unpackDraco;
