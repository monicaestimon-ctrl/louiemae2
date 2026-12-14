import { useEffect, useRef, useState, type ComponentRef } from 'react';
import type { DimsCm } from '../lib/holmDims';
import { fitToDims, loadGLB, LX, useThree } from './threeLoader';

/** A turntable: one 3D model, lit, turning slowly, with its W × D × H beneath. */
export function Turntable({
  url,
  dims,
  height = 260,
}: {
  url: string;
  dims: DimsCm | null;
  height?: number;
}) {
  const cv = useRef<ComponentRef<'canvas'>>(null);
  const [three, failed] = useThree();
  // The error belongs to the model that failed, so a different url starts clean.
  const [failure, setFailure] = useState<{ url: string; message: string } | null>(null);
  const err = failure?.url === url ? failure.message : '';

  useEffect(() => {
    if (!three || !url || !cv.current) return;
    const T = three;
    const canvas = cv.current;
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;

    const scene = new T.Scene();
    const cam = new T.PerspectiveCamera(30, 1, 0.01, 100);
    scene.add(new T.HemisphereLight('#FFF6EA', '#B8A58C', 1.2 * LX));
    const sun = new T.DirectionalLight('#FFF4E5', 2.4 * LX);
    sun.position.set(2, 4, 3);
    sun.castShadow = true;
    scene.add(sun);

    const ground = new T.Mesh(new T.CircleGeometry(4, 48), new T.ShadowMaterial({ opacity: 0.18 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    let raf = 0;
    let live = true;
    const group = new T.Group();
    scene.add(group);

    loadGLB(url, renderer).then(
      (obj) => {
        if (!live) return;
        fitToDims(T, obj, dims || { w: 100, d: 100, h: 100 });
        group.add(obj);
        const size = new T.Box3().setFromObject(group).getSize(new T.Vector3());
        const radius = Math.max(size.x, size.y, size.z) * 1.9;
        const tick = (t: number) => {
          if (!live) return;
          const w = canvas.clientWidth;
          const h = canvas.clientHeight;
          if (canvas.width !== w * renderer.getPixelRatio()) {
            renderer.setSize(w, h, false);
            cam.aspect = w / h;
            cam.updateProjectionMatrix();
          }
          group.rotation.y = t / 3000;
          cam.position.set(radius * 0.9, radius * 0.45, radius * 0.9);
          cam.lookAt(0, size.y * 0.45, 0);
          renderer.render(scene, cam);
          raf = window.requestAnimationFrame(tick);
        };
        raf = window.requestAnimationFrame(tick);
      },
      () => {
        if (live) setFailure({ url, message: 'This model could not be read.' });
      }
    );

    return () => {
      live = false;
      window.cancelAnimationFrame(raf);
      renderer.dispose();
    };
  }, [three, url, dims]);

  return (
    <div className="tt" style={{ height }}>
      {failed || err ? (
        <p className="sx-note">{err || '3D could not load.'}</p>
      ) : (
        <canvas ref={cv} />
      )}
      {dims && (
        <span className="tt-dims mono">
          {dims.w} × {dims.d} × {dims.h} cm
        </span>
      )}
    </div>
  );
}
