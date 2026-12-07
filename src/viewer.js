import {
  AmbientLight,
  DirectionalLight,
  MOUSE,
  PerspectiveCamera,
  Scene,
  WebGLRenderer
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
        '无法创建 WebGL2 图形上下文。请在桌面 Chrome/Edge 开启“使用图形加速（如果可用）”并重启浏览器，更新显卡驱动；关闭远程桌面/虚拟机后再试。可访问 https://webglreport.com 检查 WebGL 2 是否可用。'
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

  setModel(model) {
    const previous = this.model;
    if (previous) {
      if (model) model.object.rotation.y = previous.object.rotation.y;
      this.scene.remove(previous.object);
      previous.dispose?.();
    }
    this.model = model;
    if (model) this.scene.add(model.object);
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
