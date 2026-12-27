import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from '../lib/three.module.min.js';

const source = readFileSync(new URL('../src/game.js', import.meta.url), 'utf8');
const code = source.slice(source.indexOf('const cameraVolume ='), source.indexOf('function renderCampus()'));
const camera = new THREE.PerspectiveCamera(45, 16/9, 0.1, 135);
const state = {activeShop:'domestic'};
const renderer = {shadowMap:{enabled:true, needsUpdate:true}};
const light = new THREE.DirectionalLight();
light.position.set(12,22,12);
const { shopViews, tickShop, updateShopViews, cullScenery, fitCampusShadows } =
  Function('THREE','camera','state','renderer','dirLight','SEA_OX','EGYPT_OX','GREECE_OX','showPerf',
    code + '\nreturn {shopViews,tickShop,updateShopViews,cullScenery,fitCampusShadows}')(
    THREE,camera,state,renderer,light,90,280,420,true);

for (const fps of [24,30,60,90,120]) {
  let total=0, calls=0;
  const view=shopViews.sea;
  view.inView=false;
  for (let i=0;i<fps*10;i++) tickShop('sea',1/fps,step=>{
    assert.ok(step<=0.05);
    total+=step;
    calls++;
  });
  console.log(fps,total,calls,view.pending);assert.ok(Math.abs(total-10)<1e-6);
  assert.equal(calls,200);
  tickShop('sea',0.04,()=>assert.fail('premature tick'));
  view.inView=true;
  tickShop('sea',0.03,step=>{assert.ok(step<=0.05);total+=step;});
  assert.ok(Math.abs(total-10.07)<1e-6);
}
const root=new THREE.Group();
for(const x of [0,90]) {
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());
  mesh.position.x=x;
  mesh.updateMatrix();
  mesh.matrixAutoUpdate=false;
  mesh.castShadow=true;
  root.add(mesh);
}
for(const x of [0,90,0]) {
  camera.position.set(x,16,15);
  camera.lookAt(x,0,0);
  state.activeShop=x?'sea':'domestic';
  updateShopViews();
  cullScenery(root);
  assert.deepEqual(root.children.map(g=>g.visible),[!x,!!x]);
  assert.equal(shopViews.sea.inView,!!x);
  light.position.set(x+12,22,12);
  light.target.position.set(x,0,-2);
  fitCampusShadows();
  const sc=light.shadow.camera;
  assert.ok(sc.left<sc.right && sc.bottom<sc.top);
  const p=new THREE.Vector3(x,0,0).project(sc);
  assert.ok(Math.abs(p.x)<1 && Math.abs(p.y)<1);
}
console.log('PASS: time conservation, 20 Hz, entry flush, cell and shadow visibility');
