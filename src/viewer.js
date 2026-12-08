import {
  AmbientLight,
  DirectionalLight,
  MOUSE,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
  Matrix4
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Lightweight local viewer for Lunar models.
 * Create a low-power WebGL2 context explicitly before Three.js so mobile
 * browsers get a small, predictable context instead of an antialiased default.
 */
export class Viewer {
  autoRotate = true;
  renderer;
  scene = new Scene();
  camera = new PerspectiveCamera(30, 1, 1, 12);
  controls;
  model;
  raf = 0;
  last = 0;
  resizeObserver;
  host;
  walking = false;
  walkRig = null;
  walkStartedAt = 0;
  walkLastTime = 0;
  capeSwing = 0;
  capeSwingVelocity = 0;

  constructor(host, freeRotate = false) {
    this.host = host;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', 'Lunar 3D player preview');
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';

    const contextAttributes = {
      alpha: true,
      antialias: false,
      depth: true,
      stencil: false,
      powerPreference: 'low-power',
      failIfMajorPerformanceCaveat: false,
      preserveDrawingBuffer: false
    };
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    contextAttributes.powerPreference = isMobile ? 'low-power' : 'high-performance';
    let context = canvas.getContext('webgl2', contextAttributes);
    // Retry with conservative defaults in case a desktop driver rejects optional attributes.
    if (!context) {
      context = canvas.getContext('webgl2', {
        alpha: true, antialias: false, depth: true, stencil: false,
        failIfMajorPerformanceCaveat: false
      });
    }
    if (!context) {
      throw new Error(
        'Could not create a WebGL2 graphics context. In desktop Chrome/Edge, turn on “Use graphics acceleration when available”, restart the browser and update your graphics driver, then try again outside remote desktop or a virtual machine. Check WebGL 2 support at https://webglreport.com.'
      );
    }

    this.renderer = new WebGLRenderer({
      canvas,
      context,
      alpha: true,
      antialias: false,
      powerPreference: 'low-power',
      failIfMajorPerformanceCaveat: false
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    host.appendChild(this.renderer.domElement);

    this.scene.add(new AmbientLight(0xffffff, 2.2));
    const key = new DirectionalLight(0xffffff, 1.4);
    key.position.set(-2, 3, -4);
    this.scene.add(key);

    this.camera.position.set(0, 0.5, -4.2);
    this.setFreeRotate(freeRotate);

    this.renderer.domElement.addEventListener('pointerdown', (event) => {
      if (this.controls) {
        this.controls.mouseButtons.LEFT = event.shiftKey ? MOUSE.PAN : MOUSE.ROTATE;
      }
    }, { capture: true });

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (!width || !height) return;
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.controls?.handleResize?.();
    };
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(host);
    resize();

    const frame = (time) => {
      this.raf = requestAnimationFrame(frame);
      const model = this.model;
      if (model) {
        if (this.autoRotate && this.last) {
          model.object.rotation.y += Math.min(time - this.last, 100) * 0.0002;
        }
        model.tick?.(time);
        if (this.walking) this.updateWalkCycle(time);
      }
      this.last = time;
      this.controls?.update();
      this.renderer.render(this.scene, this.camera);
    };
    this.raf = requestAnimationFrame(frame);
  }

  setFreeRotate(free) {
    this.controls?.dispose();
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(0, 0.5, -4.2);
    this.camera.lookAt(0, 0, 0);
    const controls = new OrbitControls(this.camera, this.renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.minDistance = 2;
    controls.maxDistance = 9;
    controls.maxPolarAngle = Math.PI * 0.95;
    controls.minPolarAngle = Math.PI * 0.05;
    if (free) controls.rotateSpeed = 3;
    this.controls = controls;
  }


  setWalking(enabled) {
    this.walking = Boolean(enabled);
    this.walkStartedAt = performance.now();
    this.walkLastTime = this.walkStartedAt;
    this.capeSwing = 0;
    this.capeSwingVelocity = 0;
    if (!this.walking) this.restoreWalkPose();
  }

  prepareWalkRig(model) {
    const wanted = new Set(['left_leg', 'right_leg', 'left_arm', 'right_arm']);
    const found = new Map();
    let bodyRoot = null;
    model?.object?.traverse?.((object) => {
      if (object.isSkinnedMesh && !bodyRoot) bodyRoot = object.parent;
      if (object.isBone && wanted.has(object.name) && !found.has(object.name)) {
        found.set(object.name, object);
      }
    });
    this.walkRig = {
      bones: [...found.entries()].map(([name, bone]) => ({
        name,
        bone,
        base: bone.matrix.clone(),
        delta: new Matrix4(),
        sign: name === 'left_leg' || name === 'right_arm' ? 1 : -1,
        amount: name.endsWith('leg') ? 0.34 : 0.19
      })),
      bodyRoot,
      bodyRootY: bodyRoot?.position.y ?? 0,
      cape: model?.officialCape ?? null,
      capeBase: model?.officialCape ? {
        x: model.officialCape.rotation.x,
        y: model.officialCape.rotation.y,
        z: model.officialCape.rotation.z
      } : null
    };
    this.restoreWalkPose();
  }

  restoreWalkPose() {
    if (!this.walkRig) return;
    for (const item of this.walkRig.bones) {
      item.bone.matrix.copy(item.base);
      item.bone.matrixWorldNeedsUpdate = true;
    }
    const { cape, capeBase, bodyRoot, bodyRootY } = this.walkRig;
    if (cape && capeBase) {
      cape.rotation.set(capeBase.x, capeBase.y, capeBase.z);
    }
    this.capeSwing = 0;
    this.capeSwingVelocity = 0;
  }

  updateWalkCycle(time) {
    const rig = this.walkRig;
    if (!rig) return;
    const elapsed = Math.max(0, time - this.walkStartedAt) / 1000;
    const phase = elapsed * Math.PI * 2 * 1.12;
    const stride = Math.sin(phase);
    for (const item of rig.bones) {
      const amount = stride * item.amount * item.sign;
      item.bone.matrix.copy(item.base).multiply(item.delta.makeRotationX(amount));
      item.bone.matrixWorldNeedsUpdate = true;
    }

    // A small spring response trails the gait, so the cape lags behind the torso
    // instead of rotating rigidly with each step.
    if (rig.cape && rig.capeBase) {
      const dt = Math.min(0.05, Math.max(0, (time - this.walkLastTime) / 1000));
      const target = Math.sin(phase - 0.55) * 0.16;
      const acceleration = (target - this.capeSwing) * 24 - this.capeSwingVelocity * 7.5;
      this.capeSwingVelocity += acceleration * dt;
      this.capeSwing += this.capeSwingVelocity * dt;
      // Cape motion is restricted to the shoulder's horizontal axis (pitch):
      // it swings front-to-back with inertia, without rolling left or right.
      rig.cape.rotation.set(rig.capeBase.x + this.capeSwing, rig.capeBase.y, rig.capeBase.z);
    }
    this.walkLastTime = time;
  }

  setModel(model) {
    const previous = this.model;
    if (previous) {
      if (model) model.object.rotation.y = previous.object.rotation.y;
      this.scene.remove(previous.object);
      previous.dispose?.();
    }
    this.model = model;
    this.walkRig = null;
    if (model) {
      this.scene.add(model.object);
      this.prepareWalkRig(model);
      if (this.walking) {
        this.walkStartedAt = performance.now();
        this.walkLastTime = this.walkStartedAt;
      }
    }
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.resizeObserver?.disconnect();
    this.setModel(undefined);
    this.controls?.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer?.domElement.remove();
  }
}
