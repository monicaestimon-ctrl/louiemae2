import { useEffect, useState } from 'react';
import type * as THREE from 'three';
import type { DimsCm } from '../lib/holmDims';

type ThreeNamespace = typeof THREE;

declare global {
  interface Window {
    THREE?: ThreeNamespace;
  }
}

let threePromise: Promise<ThreeNamespace> | null = null;

/** Load three.js on demand, the first time a 3D view mounts, so other pages never pay for it. */
export function loadThree(): Promise<ThreeNamespace> {
  if (window.THREE) return Promise.resolve(window.THREE);
  return (threePromise ||= import('three').then(
    (mod) => {
      window.THREE = mod;
      return mod;
    },
    (err) => {
      threePromise = null;
      throw err;
    }
  ));
}

/** Light values were tuned in three's legacy units; r155+ lights are physical, so they scale by pi. */
export const LX = Math.PI;

export function useThree(): [ThreeNamespace | null, boolean] {
  const [three, setThree] = useState<ThreeNamespace | null>(() => window.THREE || null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (three) return;
    let live = true;
    loadThree().then(
      (mod) => {
        if (live) setThree(mod);
      },
      () => {
        if (live) setFailed(true);
      }
    );
    return () => {
      live = false;
    };
  }, [three]);
  return [three, failed];
}

type LoaderInstance = {
  loadAsync: (url: string) => Promise<{ scene: THREE.Group }>;
};

let gltfPromise: Promise<LoaderInstance> | null = null;

/** GLB pieces load on demand with Draco, Meshopt and KTX2 support. */
export function gltfLoader(renderer?: THREE.WebGLRenderer): Promise<LoaderInstance> {
  return (gltfPromise ||= Promise.all([
    loadThree(),
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/loaders/DRACOLoader.js'),
    import('three/examples/jsm/loaders/KTX2Loader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]).then(([, { GLTFLoader }, { DRACOLoader }, { KTX2Loader }, { MeshoptDecoder }]) => {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('/trade/decoders/draco/');
    loader.setDRACOLoader(draco);
    loader.setMeshoptDecoder(MeshoptDecoder);
    if (renderer) {
      const ktx2 = new KTX2Loader();
      ktx2.setTranscoderPath('/trade/decoders/basis/');
      ktx2.detectSupport(renderer);
      loader.setKTX2Loader(ktx2);
    }
    return loader;
  }).catch((err) => {
    // A failed chunk or decoder import must not poison every later GLB load: retry next time.
    gltfPromise = null;
    throw err;
  }));
}

const glbCache = new Map<string, Promise<{ scene: THREE.Group }>>();

export async function loadGLB(url: string, renderer?: THREE.WebGLRenderer): Promise<THREE.Object3D> {
  if (!glbCache.has(url)) {
    glbCache.set(
      url,
      gltfLoader(renderer)
        .then((loader) => loader.loadAsync(url))
        .catch((err) => {
          glbCache.delete(url);
          throw err;
        })
    );
  }
  const gltf = await glbCache.get(url)!;
  return gltf.scene.clone(true);
}

/** Scale a model so its bounding box is exactly w × d × h metres, centred, standing on y = 0. */
export function fitToDims(T: ThreeNamespace, obj: THREE.Object3D, dims: DimsCm): THREE.Object3D {
  const box = new T.Box3().setFromObject(obj);
  const size = box.getSize(new T.Vector3());
  if (size.x > 0 && size.y > 0 && size.z > 0) {
    obj.scale.multiply(new T.Vector3(dims.w / 100 / size.x, dims.h / 100 / size.y, dims.d / 100 / size.z));
  }
  const b2 = new T.Box3().setFromObject(obj);
  const center = b2.getCenter(new T.Vector3());
  obj.position.x -= center.x;
  obj.position.z -= center.z;
  obj.position.y -= b2.min.y;
  obj.traverse((child) => {
    if ('isMesh' in child && (child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });
  return obj;
}
