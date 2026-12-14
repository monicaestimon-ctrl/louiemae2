import { describe, expect, it, vi } from 'vitest';
import { gltfLoader } from './threeLoader';

const state = vi.hoisted(() => ({ fail: true }));

vi.mock('three', () => ({ REVISION: 'fixture' }));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    constructor() {
      if (state.fail) throw new Error('GLTF chunk failed');
    }
    setDRACOLoader() {}
    setMeshoptDecoder() {}
    setKTX2Loader() {}
  },
}));
vi.mock('three/examples/jsm/loaders/DRACOLoader.js', () => ({ DRACOLoader: class { setDecoderPath() {} } }));
vi.mock('three/examples/jsm/loaders/KTX2Loader.js', () => ({ KTX2Loader: class {} }));
vi.mock('three/examples/jsm/libs/meshopt_decoder.module.js', () => ({ MeshoptDecoder: {} }));

describe('gltfLoader', () => {
  it('retries after a failed load instead of caching the rejection', async () => {
    await expect(gltfLoader()).rejects.toThrow('GLTF chunk failed');
    state.fail = false;
    const loader = await gltfLoader();
    expect(loader).toBeTruthy();
    expect(await gltfLoader()).toBe(loader);
  });
});
