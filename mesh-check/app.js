/* Calverk GLB 3D Mesh Check — Interactive WebGL2 Viewport & Client-Side Inspector App */
'use strict';

(function () {
  const SAMPLES = {
    flawed: {
      filename: 'sample_flawed_assembly.glb',
      glbPath: '../assets/samples/sample_flawed_assembly.glb',
      jsPath: '../assets/samples/sample_flawed_assembly.js',
    },
    clean: {
      filename: 'sample_clean_assembly.glb',
      glbPath: '../assets/samples/sample_clean_assembly.glb',
      jsPath: '../assets/samples/sample_clean_assembly.js',
    },
  };

  // 1x1 neutral transparent PNG data URI used to block any external texture/image URL
  const BLOCKED_EXTERNAL_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  const els = {
    dropOverlay: document.getElementById('drop-overlay'),
    viewportWrap: document.getElementById('viewport-wrap'),
    canvas: document.getElementById('world'),
    focusBanner: document.getElementById('focus-banner'),
    focusBannerText: document.getElementById('focus-banner-text'),
    btnExitFocus: document.getElementById('btn-exit-focus'),
    loading: document.getElementById('viewport-loading'),
    loadingText: document.getElementById('viewport-loading-text'),
    vpError: document.getElementById('viewport-error'),
    btnReset: document.getElementById('btn-reset-view'),
    btnWire: document.getElementById('btn-wireframe'),
    btnMobileOrbit: document.getElementById('btn-mobile-orbit'),
    btnFlawed: document.getElementById('btn-sample-flawed'),
    btnClean: document.getElementById('btn-sample-clean'),
    dropZone: document.getElementById('drop-zone'),
    fileInput: document.getElementById('file-input'),
    fileError: document.getElementById('file-error'),
    fileErrorTitle: document.getElementById('file-error-title'),
    fileErrorDetail: document.getElementById('file-error-detail'),
    fileErrorPrev: document.getElementById('file-error-prev'),
    btnDismissError: document.getElementById('btn-dismiss-error'),
    verdictCard: document.getElementById('verdict-card'),
    statusBadge: document.getElementById('status-badge'),
    verdictFile: document.getElementById('verdict-file'),
    verdictSummary: document.getElementById('verdict-summary'),
    mParts: document.getElementById('m-parts'),
    mTris: document.getElementById('m-tris'),
    mDims: document.getElementById('m-dims'),
    mTime: document.getElementById('m-time'),
    btnCopy: document.getElementById('btn-copy-report'),
    partialBox: document.getElementById('partial-box'),
    partialBoxTitle: document.getElementById('partial-box-title'),
    partialBoxLead: document.getElementById('partial-box-lead'),
    partialList: document.getElementById('partial-list'),
    partialCliLink: document.getElementById('partial-cli-link'),
    findingsList: document.getElementById('findings-list'),
  };

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mobileMedia = window.matchMedia('(max-width: 900px)');

  const state = {
    renderer: null,
    scene: null,
    camera: null,
    orbit: null,
    modelGroup: null,
    helperGroup: null,
    floorMesh: null,
    gridHelper: null,
    sunLight: null,
    meshEntries: [], // { nodeIndex, name, mesh, baseMaterials, box }
    modelCenter: new THREE.Vector3(),
    modelSize: new THREE.Vector3(2, 2, 2),
    modelRadius: 2.0,
    report: null,
    activeSampleKey: 'flawed',
    selectedIssueId: null,
    wireframe: false,
    mobileOrbitActive: false,
    isLoading: false,
    flight: null,
    dirty: true,
    loadSeq: 0,
    dragDepth: 0,
    copyTimer: null,
  };

  function getDisplayStatus(status) {
    return status === 'HELD' ? 'PARTIAL' : status;
  }

  /* ------------------------------------------------------------------ */
  /* 1. Strict Offline LoadingManager for GLTFLoader (Zero External IO) */
  /* ------------------------------------------------------------------ */

  function createOfflineGltfLoader() {
    const manager = new THREE.LoadingManager();
    manager.setURLModifier((url) => {
      if (typeof url === 'string' && (url.startsWith('blob:') || url.startsWith('data:'))) {
        return url;
      }
      return BLOCKED_EXTERNAL_DATA_URI;
    });
    return new Loader.GLTFLoader(manager);
  }

  /* ------------------------------------------------------------------ */
  /* 2. Mobile Scroll-Safe Orbit Toggle                                 */
  /* ------------------------------------------------------------------ */

  function syncOrbitInteractionMode() {
    if (!state.orbit) return;
    const isMobile = mobileMedia.matches;
    if (!isMobile) {
      state.orbit.enabled = true;
      els.canvas.style.touchAction = 'none';
      els.viewportWrap?.classList.remove('orbit-active');
      if (els.btnMobileOrbit) {
        els.btnMobileOrbit.setAttribute('aria-pressed', 'false');
        els.btnMobileOrbit.textContent = 'Tap to orbit';
      }
      return;
    }
    state.orbit.enabled = state.mobileOrbitActive;
    // Override OrbitControls' inline `touch-action: none` so single-finger vertical page scroll works on mobile
    els.canvas.style.touchAction = state.mobileOrbitActive ? 'none' : 'pan-y';
    els.viewportWrap?.classList.toggle('orbit-active', state.mobileOrbitActive);
    if (els.btnMobileOrbit) {
      els.btnMobileOrbit.setAttribute('aria-pressed', state.mobileOrbitActive ? 'true' : 'false');
      els.btnMobileOrbit.textContent = state.mobileOrbitActive ? 'Done orbiting' : 'Tap to orbit';
    }
  }

  function setMobileOrbit(active) {
    state.mobileOrbitActive = Boolean(active);
    syncOrbitInteractionMode();
  }

  /* ------------------------------------------------------------------ */
  /* 3. WebGL2 Scene Initialization                                     */
  /* ------------------------------------------------------------------ */

  function initThree() {
    const opts = {
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    };
    const gl = els.canvas.getContext('webgl2', opts);
    if (!gl) {
      showViewportError('WebGL 2 is required for 3D preview. Geometric preflight still runs in your browser.');
      return false;
    }

    const renderer = new THREE.WebGLRenderer({ canvas: els.canvas, context: gl, ...opts });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 5000);
    const orbit = new Controls.OrbitControls(camera, els.canvas);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    orbit.addEventListener('start', () => {
      state.flight = null;
      els.canvas.dataset.moving = 'false';
    });
    orbit.addEventListener('change', () => {
      state.dirty = true;
    });

    const hemi = new THREE.HemisphereLight(0xf6faff, 0xb7c9d9, 1.55);
    const sun = new THREE.DirectionalLight(0xfffdf9, 2.15);
    sun.position.set(6, 10, 8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.normalBias = 0.012;
    const rim = new THREE.DirectionalLight(0xcbe2f8, 1.05);
    rim.position.set(-7, 5, -6);

    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShadowMaterial({ opacity: 0.14 })
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.receiveShadow = true;

    const modelGroup = new THREE.Group();
    const helperGroup = new THREE.Group();
    scene.add(hemi, sun, sun.target, rim, floorMesh, modelGroup, helperGroup);

    state.renderer = renderer;
    state.scene = scene;
    state.camera = camera;
    state.orbit = orbit;
    state.sunLight = sun;
    state.floorMesh = floorMesh;
    state.modelGroup = modelGroup;
    state.helperGroup = helperGroup;

    syncOrbitInteractionMode();
    if (mobileMedia.addEventListener) {
      mobileMedia.addEventListener('change', syncOrbitInteractionMode);
    }

    function handleResize() {
      const w = els.canvas.clientWidth;
      const h = els.canvas.clientHeight;
      if (!w || !h) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      state.dirty = true;
      syncOrbitInteractionMode();
    }

    handleResize();
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(handleResize).observe(els.canvas.parentElement);
    } else {
      window.addEventListener('resize', handleResize);
    }

    els.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      showViewportError('WebGL graphics context lost. Reload the page to restore 3D preview.');
    });

    els.canvas.addEventListener('keydown', (e) => {
      if (e.key === 'Home' || e.key === 'Escape') {
        selectIssue(null);
      }
    });

    // Click on 3D canvas: select defect mesh, or click blank canvas / healthy part to exit isolation
    const raycaster = new THREE.Raycaster();
    let downPt = null;
    els.canvas.addEventListener('pointerdown', (e) => {
      downPt = e.isPrimary ? [e.clientX, e.clientY] : null;
    });
    els.canvas.addEventListener('pointerup', (e) => {
      if (!downPt || Math.hypot(e.clientX - downPt[0], e.clientY - downPt[1]) > 5) {
        downPt = null;
        return;
      }
      downPt = null;

      // On mobile in scroll-safe mode, tapping the canvas activates 3D orbit (or selects defect if tapped directly)
      if (mobileMedia.matches && !state.mobileOrbitActive && !state.selectedIssueId) {
        setMobileOrbit(true);
      }

      if (!state.report || !state.meshEntries.length || state.isLoading) return;
      const rect = els.canvas.getBoundingClientRect();
      raycaster.setFromCamera(
        {
          x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
          y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
        },
        camera
      );
      const hits = raycaster.intersectObjects(state.modelGroup.children, true);
      if (!hits.length) {
        if (state.selectedIssueId !== null) selectIssue(null);
        return;
      }
      const hitMesh = hits[0].object;
      const entry = state.meshEntries.find((m) => m.mesh === hitMesh);
      if (!entry) {
        if (state.selectedIssueId !== null) selectIssue(null);
        return;
      }
      const match = state.report.issues.find((iss) =>
        (Array.isArray(iss.partNodeIndices) && entry.nodeIndex !== null && iss.partNodeIndices.includes(entry.nodeIndex)) ||
        (Array.isArray(iss.parts) && iss.parts.includes(entry.name))
      );
      if (match) {
        selectIssue(state.selectedIssueId === match.id ? null : match.id);
      } else if (state.selectedIssueId !== null) {
        selectIssue(null);
      }
    });

    function tick(now) {
      if (state.flight) {
        const dur = reducedMotion.matches ? 1 : 520;
        const t = Math.min(1, (now - state.flight.start) / dur);
        const k = t * t * (3 - 2 * t);
        camera.position.lerpVectors(state.flight.fromPos, state.flight.toPos, k);
        orbit.target.lerpVectors(state.flight.fromTarget, state.flight.toTarget, k);
        orbit.update();
        state.dirty = true;
        if (t >= 1) {
          state.flight = null;
          els.canvas.dataset.moving = 'false';
        }
      } else if (orbit.enabled) {
        if (orbit.update()) state.dirty = true;
      }

      if (state.dirty) {
        renderer.render(scene, camera);
        els.canvas.dataset.eye = camera.position.toArray().map((n) => n.toFixed(3)).join(',');
        els.canvas.dataset.target = orbit.target.toArray().map((n) => n.toFixed(3)).join(',');
        state.dirty = false;
      }
      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
    return true;
  }

  function showViewportError(msg) {
    els.loading.hidden = true;
    els.vpError.textContent = msg;
    els.vpError.hidden = false;
    els.canvas.dataset.state = 'error';
  }

  /* ------------------------------------------------------------------ */
  /* 4. Loading Sample & Local GLB Files (HTTP + file:// compatible)    */
  /* ------------------------------------------------------------------ */

  function decodeBase64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  async function fetchSampleBuffer(sampleKey) {
    const spec = SAMPLES[sampleKey];
    if (!spec) throw new Error('Unknown built-in sample.');
    if (window.location.protocol === 'file:') {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = spec.jsPath;
        script.onload = () => {
          script.remove();
          resolve();
        };
        script.onerror = () => {
          script.remove();
          reject(new Error('Offline sample bundle missing: ' + spec.jsPath));
        };
        document.head.appendChild(script);
      });
      const b64 = window.calverkLocalSample;
      delete window.calverkLocalSample;
      if (!b64) throw new Error('Offline sample payload is empty.');
      return { buffer: decodeBase64ToArrayBuffer(b64), filename: spec.filename };
    }
    const url = new URL(spec.glbPath, window.location.href);
    if (url.origin !== window.location.origin) {
      throw new Error('Only local same-origin sample models are allowed.');
    }
    const resp = await fetch(url, { redirect: 'error' });
    if (!resp.ok) throw new Error(`Failed to fetch local sample (${resp.status}).`);
    return { buffer: await resp.arrayBuffer(), filename: spec.filename };
  }

  function clearGroup(group) {
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      child.traverse?.((obj) => {
        if (obj.geometry) obj.geometry.dispose?.();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => m.dispose?.());
        }
      });
    }
  }

  function resolveGltfNodeIndex(obj, associations) {
    if (!associations) return null;
    let cur = obj;
    while (cur) {
      const assoc = associations.get(cur);
      if (assoc && typeof assoc.nodes === 'number') {
        return assoc.nodes;
      }
      cur = cur.parent;
    }
    return null;
  }

  function mountThreeScene(gltf) {
    clearGroup(state.modelGroup);
    clearGroup(state.helperGroup);
    state.meshEntries = [];

    const root = gltf.scene || (gltf.scenes && gltf.scenes[0]);
    if (!root) throw new Error('glTF file contains no renderable scene.');

    const associations = gltf.parser && gltf.parser.associations ? gltf.parser.associations : null;
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;

      const origList = Array.isArray(obj.material) ? obj.material : [obj.material];
      const cloned = origList.map((m) => {
        const cm = m ? m.clone() : new THREE.MeshStandardMaterial({ color: 0x7a90a4, metalness: 0.25, roughness: 0.5 });
        cm.wireframe = state.wireframe;
        return cm;
      });
      obj.material = Array.isArray(obj.material) ? cloned : cloned[0];

      const nodeIndex = resolveGltfNodeIndex(obj, associations);
      const box = new THREE.Box3().setFromObject(obj);
      state.meshEntries.push({
        nodeIndex,
        name: obj.name || (obj.parent && obj.parent.name) || `node_${nodeIndex ?? state.meshEntries.length}`,
        mesh: obj,
        baseMaterials: cloned.map((cm) => ({
          color: cm.color ? cm.color.clone() : new THREE.Color(0x7a90a4),
          emissive: cm.emissive ? cm.emissive.clone() : new THREE.Color(0x000000),
          opacity: cm.opacity !== undefined ? cm.opacity : 1,
          transparent: Boolean(cm.transparent),
          depthWrite: cm.depthWrite !== undefined ? cm.depthWrite : true,
          side: cm.side,
        })),
        box,
      });
    });

    state.modelGroup.add(root);
    const fullBox = new THREE.Box3().setFromObject(root);
    const size = fullBox.getSize(new THREE.Vector3());
    const center = fullBox.getCenter(new THREE.Vector3());
    const radius = Math.max(size.length() * 0.5, 0.25);

    state.modelCenter.copy(center);
    state.modelRadius = radius;
    state.modelSize.copy(size);

    const span = Math.max(size.x, size.z, radius * 2.2) * 3.0;
    state.floorMesh.scale.set(span, span, 1);
    state.floorMesh.position.set(center.x, fullBox.min.y - Math.max(radius * 0.001, 0.0005), center.z);

    if (state.gridHelper) {
      state.scene.remove(state.gridHelper);
      state.gridHelper.geometry?.dispose?.();
      state.gridHelper.material?.dispose?.();
    }
    const gridSize = Math.max(radius * 3.2, 2.0);
    const grid = new THREE.GridHelper(gridSize, 16, 0xc3d3e2, 0xd9e4ee);
    grid.position.set(center.x, fullBox.min.y - Math.max(radius * 0.0015, 0.0008), center.z);
    state.gridHelper = grid;
    state.scene.add(grid);

    const sun = state.sunLight;
    sun.position.set(center.x + radius * 1.9, center.y + radius * 2.7, center.z + radius * 2.1);
    sun.target.position.copy(center);
    sun.target.updateMatrixWorld();
    const sc = sun.shadow.camera;
    const d = radius * 1.65;
    sc.left = -d; sc.right = d; sc.top = d; sc.bottom = -d;
    sc.near = Math.max(radius * 0.05, 0.05);
    sc.far = radius * 10;
    sc.updateProjectionMatrix();

    state.camera.near = Math.max(radius * 0.004, 0.005);
    state.camera.far = Math.max(radius * 80, 1000);
    state.camera.updateProjectionMatrix();
    state.orbit.minDistance = radius * 0.22;
    state.orbit.maxDistance = radius * 10;

    flyToOverview(true);
    els.loading.hidden = true;
    els.vpError.hidden = true;
    els.canvas.dataset.state = 'ready';
    els.canvas.dataset.parts = String(state.meshEntries.length);
  }

  /* ------------------------------------------------------------------ */
  /* 5. Camera Flight & Node-Index-Bound Defect Highlighting            */
  /* ------------------------------------------------------------------ */

  function flyToOverview(instant) {
    if (!state.camera || !state.orbit) return;
    const aspect = state.camera.aspect || 1.3;
    const vFovRad = THREE.MathUtils.degToRad(state.camera.fov);
    const tanHalfV = Math.tan(vFovRad * 0.5);
    const tanHalfH = tanHalfV * aspect;
    const sz = state.modelSize || new THREE.Vector3(state.modelRadius * 2, state.modelRadius * 2, state.modelRadius * 2);
    const horizSpan = Math.hypot(sz.x, sz.z);
    const fitV = (sz.y * 0.62) / tanHalfV + horizSpan * 0.35;
    const fitH = (horizSpan * 0.58) / tanHalfH + horizSpan * 0.25;
    const dist = Math.max(fitV, fitH, state.modelRadius * 2.45);
    const dir = new THREE.Vector3(0.72, 0.36, 0.96).normalize();
    const toPos = state.modelCenter.clone().addScaledVector(dir, dist);
    startFlight(toPos, state.modelCenter.clone(), instant);
  }

  function startFlight(toPos, toTarget, instant) {
    if (!state.camera || !state.orbit) return;
    if (instant || reducedMotion.matches) {
      state.flight = null;
      state.camera.position.copy(toPos);
      state.orbit.target.copy(toTarget);
      state.orbit.update();
      els.canvas.dataset.moving = 'false';
      state.dirty = true;
      return;
    }
    state.flight = {
      start: performance.now(),
      fromPos: state.camera.position.clone(),
      fromTarget: state.orbit.target.clone(),
      toPos,
      toTarget,
    };
    els.canvas.dataset.moving = 'true';
    state.dirty = true;
  }

  function entryMatchesSet(entry, nodeSet, nameSet) {
    if (entry.nodeIndex !== null && nodeSet.size > 0) {
      return nodeSet.has(entry.nodeIndex);
    }
    return nameSet.has(entry.name);
  }

  function clearAllHighlights() {
    if (els.focusBanner) els.focusBanner.hidden = true;
    if (els.btnReset) els.btnReset.textContent = 'Reset view';
    if (!state.renderer || !state.helperGroup) return;
    clearGroup(state.helperGroup);
    for (const entry of state.meshEntries) {
      const mats = Array.isArray(entry.mesh.material) ? entry.mesh.material : [entry.mesh.material];
      mats.forEach((m, idx) => {
        const base = entry.baseMaterials[idx];
        m.wireframe = state.wireframe;
        m.color?.copy(base.color);
        m.emissive?.copy(base.emissive);
        m.transparent = base.transparent;
        m.opacity = base.opacity;
        m.depthWrite = base.depthWrite;
        m.side = base.side;
        m.needsUpdate = true;
      });
    }
    els.canvas.dataset.highlightedMeshes = '0';
    state.dirty = true;
  }

  function applyHighlight(issue) {
    if (!state.renderer || !state.helperGroup) {
      els.canvas.dataset.highlightedMeshes = '0';
      return;
    }
    clearGroup(state.helperGroup);
    const report = state.report;
    const errorNodeIds = new Set();
    const errorNames = new Set();
    const warnNodeIds = new Set();
    const warnNames = new Set();

    if (report) {
      for (const iss of report.issues) {
        const nSet = iss.severity === 'error' ? errorNodeIds : warnNodeIds;
        const sSet = iss.severity === 'error' ? errorNames : warnNames;
        (iss.partNodeIndices || []).forEach((id) => nSet.add(id));
        (iss.parts || []).forEach((n) => sSet.add(n));
      }
    }

    const focusPrimaryNodes = new Set();
    const focusPrimaryNames = new Set();
    const focusSecondaryNodes = new Set();
    const focusSecondaryNames = new Set();

    if (issue) {
      if (Array.isArray(issue.partNodeIndices) && issue.partNodeIndices.length > 0) {
        focusPrimaryNodes.add(issue.partNodeIndices[0]);
        issue.partNodeIndices.slice(1).forEach((id) => focusSecondaryNodes.add(id));
      }
      if (Array.isArray(issue.parts) && issue.parts.length > 0) {
        focusPrimaryNames.add(issue.parts[0]);
        issue.parts.slice(1).forEach((n) => focusSecondaryNames.add(n));
      }
      if (typeof issue.relatedNodeIndex === 'number') {
        focusSecondaryNodes.add(issue.relatedNodeIndex);
      } else if (issue.relatedPart && issue.relatedPart !== 'Reference Floor Plane') {
        focusSecondaryNames.add(issue.relatedPart);
      }
    }

    const isolating = Boolean(focusPrimaryNodes.size > 0 || focusPrimaryNames.size > 0);
    let highlightedMeshCount = 0;

    for (const entry of state.meshEntries) {
      const mats = Array.isArray(entry.mesh.material) ? entry.mesh.material : [entry.mesh.material];
      const isPrimary = entryMatchesSet(entry, focusPrimaryNodes, focusPrimaryNames);
      const isSecondary = !isPrimary && entryMatchesSet(entry, focusSecondaryNodes, focusSecondaryNames);
      const isAnyError = entryMatchesSet(entry, errorNodeIds, errorNames);
      const isAnyWarn = entryMatchesSet(entry, warnNodeIds, warnNames);

      if (isolating && isPrimary) highlightedMeshCount++;

      mats.forEach((m, idx) => {
        const base = entry.baseMaterials[idx];
        m.wireframe = state.wireframe;
        if (isolating) {
          if (isPrimary) {
            m.color?.setHex(issue.severity === 'error' ? 0xd92d20 : 0xd97706);
            m.emissive?.setHex(issue.severity === 'error' ? 0x4a0d09 : 0x3b1f00);
            m.transparent = false;
            m.opacity = 1.0;
            m.depthWrite = true;
            m.side = THREE.DoubleSide;
          } else if (isSecondary) {
            m.color?.setHex(0x1658cc);
            m.emissive?.setHex(0x092452);
            m.transparent = true;
            m.opacity = 0.42;
            m.depthWrite = false;
            m.side = base.side;
          } else {
            m.color?.copy(base.color);
            m.emissive?.setHex(0x000000);
            m.transparent = true;
            m.opacity = 0.16;
            m.depthWrite = false;
            m.side = base.side;
          }
        } else {
          // Stronger high-contrast overview tint so defective parts stand out immediately
          if (isAnyError) {
            m.color?.copy(base.color).lerp(new THREE.Color(0xd92d20), 0.72);
            m.emissive?.setHex(0x450b07);
            m.transparent = false;
            m.opacity = 1.0;
            m.depthWrite = true;
            m.side = THREE.DoubleSide;
          } else if (isAnyWarn) {
            m.color?.copy(base.color).lerp(new THREE.Color(0xd97706), 0.55);
            m.emissive?.setHex(0x2e1600);
            m.transparent = false;
            m.opacity = 1.0;
            m.depthWrite = true;
            m.side = base.side;
          } else {
            m.color?.copy(base.color);
            m.emissive?.copy(base.emissive);
            m.transparent = base.transparent;
            m.opacity = base.opacity;
            m.depthWrite = base.depthWrite;
            m.side = base.side;
          }
        }
        m.needsUpdate = true;
      });

      if (isolating && isPrimary) {
        const boxHelper = new THREE.Box3Helper(entry.box, issue.severity === 'error' ? 0xb42318 : 0x9a4b00);
        state.helperGroup.add(boxHelper);
      }
    }

    els.canvas.dataset.highlightedMeshes = String(highlightedMeshCount);

    // Draw solid cylinder measurement strut + end-cap markers for floating witness gap
    if (issue && issue.witness && issue.witness.length === 2) {
      const pA = new THREE.Vector3(...issue.witness[0]);
      const pB = new THREE.Vector3(...issue.witness[1]);
      const segLen = pA.distanceTo(pB);
      const markerMat = new THREE.MeshBasicMaterial({ color: 0xb42318 });

      if (segLen > 1e-5) {
        const strutR = Math.max(Math.min(segLen * 0.12, state.modelRadius * 0.008), 0.004);
        const strutGeo = new THREE.CylinderGeometry(strutR, strutR, segLen, 10);
        const strut = new THREE.Mesh(strutGeo, markerMat);
        const mid = pA.clone().lerp(pB, 0.5);
        strut.position.copy(mid);
        const dirVec = pB.clone().sub(pA).normalize();
        strut.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirVec);
        state.helperGroup.add(strut);
      }

      const dotRadius = Math.max(Math.min(segLen * 0.26, state.modelRadius * 0.014), 0.008);
      const dotGeo = new THREE.SphereGeometry(dotRadius, 12, 12);
      const mA = new THREE.Mesh(dotGeo, markerMat);
      const mB = new THREE.Mesh(dotGeo, markerMat);
      mA.position.copy(pA);
      mB.position.copy(pB);
      state.helperGroup.add(mA, mB);
    }

    if (issue && issue.code === 'mesh_clipping' && issue.focusPoint) {
      const pt = new THREE.Vector3(...issue.focusPoint);
      const r = Math.max(state.modelRadius * 0.02, 0.018);
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(r, 16, 16),
        new THREE.MeshBasicMaterial({ color: 0xd92d20 })
      );
      marker.position.copy(pt);
      state.helperGroup.add(marker);
    }

    state.dirty = true;
  }

  function selectIssue(issueId) {
    state.selectedIssueId = issueId;
    els.canvas.dataset.selectedIssue = issueId || '';
    const issue = state.report && issueId
      ? state.report.issues.find((i) => i.id === issueId) || null
      : null;

    els.findingsList.querySelectorAll('.issue-btn').forEach((btn) => {
      const active = btn.dataset.issueId === issueId;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      const act = btn.querySelector('.issue-action');
      if (act) act.textContent = active ? 'Reset ×' : 'Focus ↗';
    });

    // Update top focus exit banner & dynamic Reset/Show all button label
    if (issue) {
      if (els.focusBanner && els.focusBannerText) {
        els.focusBannerText.textContent = `Focusing: ${issue.shortLabel || issue.title}`;
        els.focusBanner.hidden = false;
      }
      if (els.btnReset) els.btnReset.textContent = 'Show all parts';
    } else {
      if (els.focusBanner) els.focusBanner.hidden = true;
      if (els.btnReset) els.btnReset.textContent = 'Reset view';
    }

    applyHighlight(issue);

    if (!state.renderer || !state.camera) return;

    if (!issue) {
      flyToOverview(false);
      return;
    }

    if (window.innerWidth <= 1040 && els.viewportWrap) {
      const vpRect = els.viewportWrap.getBoundingClientRect();
      if (vpRect.bottom < 120 || vpRect.top > window.innerHeight - 120) {
        els.viewportWrap.scrollIntoView({
          behavior: reducedMotion.matches ? 'auto' : 'smooth',
          block: 'start',
        });
      }
    }

    const box = new THREE.Box3();
    let hasBox = false;
    const nodeSet = new Set(issue.partNodeIndices || []);
    const nameSet = new Set(issue.parts || []);
    for (const entry of state.meshEntries) {
      if (entryMatchesSet(entry, nodeSet, nameSet)) {
        box.union(entry.box);
        hasBox = true;
      }
    }

    let target;
    let dir;
    let dist;
    const partSpan = hasBox ? box.getSize(new THREE.Vector3()).length() : state.modelRadius * 0.8;

    if (issue.code === 'floating_part' && issue.witness && issue.witness.length === 2) {
      const wA = new THREE.Vector3(...issue.witness[0]);
      const wB = new THREE.Vector3(...issue.witness[1]);
      const gapMid = wA.clone().lerp(wB, 0.5);
      const partCenter = hasBox ? box.getCenter(new THREE.Vector3()) : gapMid;
      target = gapMid.clone().lerp(partCenter, 0.35);
      dir = new THREE.Vector3(0.72, 0.14, 0.98).normalize();
      dist = Math.max(partSpan * 2.15, state.modelRadius * 0.95);
    } else if (issue.code === 'mesh_clipping' && issue.focusPoint) {
      target = new THREE.Vector3(...issue.focusPoint);
      dir = new THREE.Vector3(0.82, 0.28, 0.95).normalize();
      dist = Math.max(partSpan * 1.15, state.modelRadius * 0.92);
    } else {
      target = issue.focusPoint
        ? new THREE.Vector3(...issue.focusPoint)
        : hasBox
          ? box.getCenter(new THREE.Vector3())
          : state.modelCenter.clone();
      dir = new THREE.Vector3(0.76, 0.34, 0.96).normalize();
      dist = Math.max(partSpan * 2.1, state.modelRadius * 0.85);
    }

    const toPos = target.clone().addScaledVector(dir, dist);
    startFlight(toPos, target, false);
  }

  /* ------------------------------------------------------------------ */
  /* 6. Render Inspection Report UI (Zero Jargon: PARTIAL & closed)     */
  /* ------------------------------------------------------------------ */

  function clearFileError() {
    els.fileError.hidden = true;
    els.fileErrorDetail.textContent = '';
    if (els.fileErrorPrev) els.fileErrorPrev.hidden = true;
  }

  function showFileError(title, detail, hasPreviousModel) {
    els.fileErrorTitle.textContent = title;
    els.fileErrorDetail.textContent = detail;
    if (els.fileErrorPrev) els.fileErrorPrev.hidden = !hasPreviousModel;
    els.fileError.hidden = false;
  }

  function syncSampleButtons() {
    els.btnFlawed.setAttribute('aria-pressed', state.activeSampleKey === 'flawed' ? 'true' : 'false');
    els.btnClean.setAttribute('aria-pressed', state.activeSampleKey === 'clean' ? 'true' : 'false');
  }

  function renderMetrics(report) {
    const s = report.summary;
    const isPreDecode = Boolean(report.budgetGuard && report.budgetGuard.stage === 'pre_decode');
    els.mParts.textContent = isPreDecode || s.watertightParts === null
      ? `${s.parts} (unverified)`
      : `${s.parts} (${s.watertightParts} closed)`;
    els.mTris.textContent = isPreDecode
      ? `${s.triangles.toLocaleString()} (declared)`
      : s.triangles.toLocaleString();
    els.mDims.textContent = isPreDecode || !s.sizeM
      ? 'Unverified'
      : `${s.sizeM[0].toFixed(2)} × ${s.sizeM[1].toFixed(2)} × ${s.sizeM[2].toFixed(2)}`;
    els.mTime.textContent = `${report.elapsedMs.toFixed(1)} ms`;
  }

  function renderVerdict(report) {
    const displayStatus = getDisplayStatus(report.status);
    els.verdictCard.dataset.status = displayStatus;
    els.statusBadge.textContent = displayStatus;
    els.verdictFile.textContent = report.file;
    if (displayStatus === 'PARTIAL') {
      els.verdictSummary.textContent = 'Browser limit reached — partial check only';
    } else {
      const partialSuffix = report.counts.held > 0 ? ' · partial check only' : '';
      els.verdictSummary.textContent =
        `${report.counts.errors} error${report.counts.errors === 1 ? '' : 's'} · ` +
        `${report.counts.warnings} warning${report.counts.warnings === 1 ? '' : 's'}${partialSuffix}`;
    }
  }

  function renderPartialBox(report) {
    const hasLimits = Array.isArray(report.heldItems) && report.heldItems.length > 0;
    if (!hasLimits) {
      els.partialBox.hidden = true;
      els.partialList.innerHTML = '';
      return;
    }

    const isBudget = Boolean(report.budgetGuard && report.budgetGuard.triggered);
    const stage = report.budgetGuard && report.budgetGuard.stage;
    els.partialBoxTitle.textContent = isBudget
      ? 'Partial check — browser limit reached'
      : 'Partial check — verification limits';

    if (isBudget) {
      if (stage === 'pre_decode') {
        els.partialBoxLead.textContent = `Model declares ${report.summary.triangles.toLocaleString()} triangles — exceeded browser decode cap (geometry decode skipped; 0 pair checks run).`;
      } else if (stage === 'full_bvh') {
        els.partialBoxLead.textContent = `Model has ${report.summary.triangles.toLocaleString()} triangles — exceeded browser full-BVH limit (basic topology & transform checks completed; 0 pairwise floating/clipping checks run).`;
      } else {
        els.partialBoxLead.textContent = "Model complexity exceeded the browser's safe check limit (checked partial pairs only).";
      }
      els.partialBoxLead.hidden = false;
    } else {
      els.partialBoxLead.textContent = '';
      els.partialBoxLead.hidden = true;
    }

    els.partialList.innerHTML = '';
    for (const h of report.heldItems) {
      if (isBudget && (h.code === 'budget_guard_partial' || h.code === 'budget_guard_exceeded' || h.code === 'pre_decode_budget_exceeded')) {
        continue;
      }
      const li = document.createElement('li');
      const b = document.createElement('strong');
      b.textContent = h.title + ': ';
      li.append(b, document.createTextNode(h.detail));
      els.partialList.appendChild(li);
    }
    els.partialList.hidden = els.partialList.children.length === 0;
    els.partialBox.hidden = false;
  }

  function renderReport(report) {
    state.isLoading = false;
    state.report = report;
    state.selectedIssueId = null;
    const displayStatus = getDisplayStatus(report.status);
    els.canvas.dataset.status = displayStatus;
    els.canvas.dataset.selectedIssue = '';
    els.canvas.dataset.executionMode = report.executionMode || 'unknown';
    if (els.focusBanner) els.focusBanner.hidden = true;
    if (els.btnReset) els.btnReset.textContent = 'Reset view';

    renderVerdict(report);
    renderMetrics(report);
    renderPartialBox(report);

    els.btnCopy.disabled = false;
    els.btnCopy.classList.remove('is-copied');
    els.btnCopy.textContent = 'Copy Report';
    els.findingsList.classList.remove('is-loading');

    const s = report.summary;
    els.findingsList.innerHTML = '';
    if (report.issues.length === 0) {
      if (report.status === 'PASS') {
        const passDiv = document.createElement('div');
        passDiv.className = 'pass-card';
        const strong = document.createElement('strong');
        strong.textContent = 'All geometric checks passed';
        const p = document.createElement('p');
        p.textContent = `0 floating parts, 0 clipping intersections, and 0 flipped normals across ${s.parts} closed part(s).`;
        passDiv.append(strong, p);
        els.findingsList.appendChild(passDiv);
      } else {
        const partialCard = document.createElement('div');
        partialCard.className = 'partial-status-card';
        const strong = document.createElement('strong');
        strong.textContent = 'Partial check only — browser limit reached';
        const p = document.createElement('p');
        p.textContent = 'No defects were found in completed checks, but full verification could not complete. Review the notice above or run the offline CLI.';
        partialCard.append(strong, p);
        els.findingsList.appendChild(partialCard);
      }
    } else {
      for (const iss of report.issues) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'issue-btn';
        btn.dataset.issueId = iss.id;
        btn.setAttribute('aria-pressed', 'false');

        const top = document.createElement('div');
        top.className = 'issue-top';

        const tag = document.createElement('span');
        tag.className = `issue-tag sev-${iss.severity}`;
        tag.textContent = `${iss.severity.toUpperCase()} · ${iss.category}`;

        const act = document.createElement('span');
        act.className = 'issue-action';
        act.textContent = 'Focus ↗';
        top.append(tag, act);

        const title = document.createElement('span');
        title.className = 'issue-title';
        title.textContent = iss.title;

        const detail = document.createElement('span');
        detail.className = 'issue-detail';
        detail.textContent = iss.detail;

        btn.append(top, title, detail);
        btn.addEventListener('click', () => {
          selectIssue(state.selectedIssueId === iss.id ? null : iss.id);
        });
        els.findingsList.appendChild(btn);
      }
    }

    applyHighlight(null);
  }

  /* ------------------------------------------------------------------ */
  /* 7. Unified Inspection Pipeline (Samples + User Files)              */
  /* ------------------------------------------------------------------ */

  function setLoadingState(filename) {
    state.isLoading = true;
    state.selectedIssueId = null;
    els.canvas.dataset.selectedIssue = '';
    clearAllHighlights();

    els.findingsList.querySelectorAll('.issue-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', 'false');
      const act = btn.querySelector('.issue-action');
      if (act) act.textContent = 'Focus ↗';
    });

    if (els.loadingText) els.loadingText.textContent = `Inspecting ${filename}…`;
    if (state.renderer) {
      els.loading.hidden = false;
      els.vpError.hidden = true;
    }

    els.verdictCard.dataset.status = 'loading';
    els.statusBadge.textContent = 'RUNNING';
    els.verdictFile.textContent = filename;
    els.verdictSummary.textContent = 'Running local geometry checks in browser worker…';

    els.mParts.textContent = '…';
    els.mTris.textContent = '…';
    els.mDims.textContent = '…';
    els.mTime.textContent = '…';

    els.btnCopy.disabled = true;
    els.partialBox.hidden = true;
    els.findingsList.classList.add('is-loading');
    els.findingsList.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  }

  function restorePreviousUiAfterError() {
    state.isLoading = false;
    els.findingsList.classList.remove('is-loading');
    els.findingsList.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    els.findingsList.querySelectorAll('.issue-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', 'false');
      const act = btn.querySelector('.issue-action');
      if (act) act.textContent = 'Focus ↗';
    });
    syncSampleButtons();

    if (state.report) {
      renderVerdict(state.report);
      renderMetrics(state.report);
      renderPartialBox(state.report);
      els.btnCopy.disabled = false;
      applyHighlight(null);
    } else {
      els.verdictCard.dataset.status = 'FAIL';
      els.statusBadge.textContent = 'ERROR';
      els.verdictSummary.textContent = 'Invalid file.';
    }
  }

  async function inspectAndDisplay(arrayBuffer, filename, activeSampleKey, engineOptions) {
    const seq = ++state.loadSeq;
    clearFileError();
    setLoadingState(filename);

    let report;
    try {
      report = await window.CalverkMeshEngine.runAsync(arrayBuffer, filename, engineOptions);
    } catch (err) {
      if (seq !== state.loadSeq) return;
      els.loading.hidden = true;
      showFileError(
        `Cannot inspect "${filename}"`,
        err && err.message ? err.message : 'Please drop a .glb or self-contained .gltf file.',
        Boolean(state.report)
      );
      restorePreviousUiAfterError();
      return;
    }

    if (seq !== state.loadSeq) return;

    // Only update sample button state AFTER successful parse (prevents broken-file button confusion)
    state.activeSampleKey = activeSampleKey;
    if (!activeSampleKey && document.activeElement && document.activeElement.blur) {
      document.activeElement.blur();
    }
    syncSampleButtons();

    // Anonymous event when user inspects their own local file (never sends filename or model content)
    if (!activeSampleKey && typeof window.calverkTrack === 'function') {
      window.calverkTrack('mesh_check_local_file', { status: getDisplayStatus(report.status) });
    }

    if (report.budgetGuard && report.budgetGuard.stage === 'pre_decode') {
      clearGroup(state.modelGroup);
      clearGroup(state.helperGroup);
      state.meshEntries = [];
      state.flight = null;
      if (state.renderer) {
        state.renderer.render(state.scene, state.camera);
        state.dirty = false;
        if (els.loadingText) {
          els.loadingText.textContent = `3D preview skipped: "${filename}" declares ${report.summary.triangles.toLocaleString()} triangles (exceeds browser pre-decode cap).`;
        }
        els.loading.hidden = false;
        els.vpError.hidden = true;
        els.canvas.dataset.state = 'held_preview_skipped';
      } else {
        els.loading.hidden = true;
      }
      els.canvas.dataset.parts = '0';
    } else if (state.renderer) {
      try {
        const loader = createOfflineGltfLoader();
        const gltf = await loader.parseAsync(arrayBuffer.slice(0), '');
        if (seq !== state.loadSeq) return;
        mountThreeScene(gltf);
      } catch (err) {
        if (seq !== state.loadSeq) return;
        clearGroup(state.modelGroup);
        clearGroup(state.helperGroup);
        state.meshEntries = [];
        showViewportError('3D preview could not render this file, but geometric preflight completed: ' + (err.message || err));
      }
    } else {
      els.loading.hidden = true;
    }

    renderReport(report);
  }

  async function loadSample(sampleKey) {
    try {
      const { buffer, filename } = await fetchSampleBuffer(sampleKey);
      await inspectAndDisplay(buffer, filename, sampleKey);
    } catch (err) {
      showFileError('Could not load sample model', err && err.message ? err.message : String(err), Boolean(state.report));
      els.loading.hidden = true;
      restorePreviousUiAfterError();
    }
  }

  async function handleLocalFile(file) {
    if (!file) return;
    if (file.size > window.CalverkMeshEngine.DEFAULT_BUDGET.maxFileBytes) {
      const mb = (file.size / (1024 * 1024)).toFixed(1);
      showFileError(
        `Cannot inspect "${file.name}"`,
        `File size (${mb} MB) exceeds the 100 MB browser preflight safety cap.`,
        Boolean(state.report)
      );
      return;
    }
    const buffer = await file.arrayBuffer();
    await inspectAndDisplay(buffer, file.name, null);
  }

  /* ------------------------------------------------------------------ */
  /* 8. Wire UI Events + Full-Window Drag-and-Drop Hijack               */
  /* ------------------------------------------------------------------ */

  function copyReportText() {
    if (!state.report) return;
    const md = window.CalverkMeshEngine.formatMarkdownReport(state.report);
    window.__lastCopiedReport = md;
    window.calverkTrack?.('mesh_check_copy_report');

    const confirm = (ok) => {
      if (state.copyTimer) clearTimeout(state.copyTimer);
      els.btnCopy.textContent = ok ? 'Copied ✓' : 'Prepared ✓';
      els.btnCopy.classList.add('is-copied');
      state.copyTimer = setTimeout(() => {
        els.btnCopy.textContent = 'Copy Report';
        els.btnCopy.classList.remove('is-copied');
      }, 2000);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(md).then(() => confirm(true)).catch(() => {
        confirm(fallbackCopy(md));
      });
    } else {
      confirm(fallbackCopy(md));
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = Boolean(document.execCommand('copy'));
    } catch (_e) {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  els.btnFlawed.addEventListener('click', () => loadSample('flawed'));
  els.btnClean.addEventListener('click', () => loadSample('clean'));
  els.btnReset.addEventListener('click', () => selectIssue(null));
  els.btnExitFocus?.addEventListener('click', () => selectIssue(null));
  els.btnDismissError?.addEventListener('click', clearFileError);
  els.btnMobileOrbit?.addEventListener('click', () => setMobileOrbit(!state.mobileOrbitActive));

  els.btnWire.addEventListener('click', () => {
    state.wireframe = !state.wireframe;
    els.btnWire.setAttribute('aria-pressed', state.wireframe ? 'true' : 'false');
    for (const entry of state.meshEntries) {
      const mats = Array.isArray(entry.mesh.material) ? entry.mesh.material : [entry.mesh.material];
      mats.forEach((m) => {
        m.wireframe = state.wireframe;
        m.needsUpdate = true;
      });
    }
    state.dirty = true;
  });
  els.btnCopy.addEventListener('click', copyReportText);

  els.dropZone.addEventListener('click', () => els.fileInput.click());
  els.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleLocalFile(file);
    e.target.value = '';
  });

  // Full-window & 3D canvas drag-and-drop capture (never let browser navigate/download dropped GLB)
  function isFileDrag(ev) {
    const dt = ev.dataTransfer;
    if (!dt) return false;
    if (dt.types && Array.from(dt.types).includes('Files')) return true;
    return Boolean(dt.files && dt.files.length > 0);
  }

  function showDropOverlay(show) {
    if (els.dropOverlay) els.dropOverlay.hidden = !show;
    els.dropZone.classList.toggle('drag-over', show);
  }

  window.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth++;
    showDropOverlay(true);
  });

  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    showDropOverlay(true);
  });

  window.addEventListener('dragleave', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) showDropOverlay(false);
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    state.dragDepth = 0;
    showDropOverlay(false);
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleLocalFile(file);
  });

  // Expose read-only state + test hook for automated regression tests
  window.__calverkMeshCheck = {
    getReport: () => state.report,
    getState: () => ({
      selectedIssueId: state.selectedIssueId,
      activeSampleKey: state.activeSampleKey,
      wireframe: state.wireframe,
      mobileOrbitActive: state.mobileOrbitActive,
      partsMounted: state.meshEntries.length,
      executionMode: state.report ? state.report.executionMode : null,
      highlightedMeshes: Number(els.canvas.dataset.highlightedMeshes || 0),
    }),
    inspectBufferWithOptions: (buffer, filename, options) => inspectAndDisplay(buffer, filename, null, options),
    selectIssue: (id) => selectIssue(id),
  };

  initThree();
  loadSample('flawed');
})();
