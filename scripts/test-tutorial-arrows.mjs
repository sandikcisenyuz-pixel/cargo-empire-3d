import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as THREE from '../lib/three.module.min.js';
const src = readFileSync('src/game.js','utf8');
const part = (a,b) => src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const run = new Function('THREE','assert', `
const scene = new THREE.Scene(), player = new THREE.Group();
player.position.set(-10,0,12);
const dropCounter={x:0,z:0}, RECEPTION_ZONE={x:0,z:-1}, CASH_DESK={amount:0};
const couriers=[{homeX:4,homeZ:6}], state={cash:500}, userSettings={lang:'tr'};
const clerkUpgradePad={x:1,z:5,cost:20}, conveyorBuildPad={x:2,z:6,cost:20}, helperUpgradePad={x:3,z:7,cost:20};
let tutStepIdx=0, guideReview=true, tutDone=false, playerIsMoving=false, elapsed=1, _lastTutRenderKey='';
const tutCardEl={style:{},classList:{remove(){},toggle(){}}},btnTutSkip={style:{}},tutProgFillEl={style:{}};
const tutBadgeEl={},tutTitleEl={},tutDescEl={},cashPillEl={},setText=()=>{},setTutGlow=()=>{};
${part('const guidePoint =','const lastGuideStep')}
const lastGuideStep=8;
let guideIdle=0,guideLastAction='';
${part('function guidePad()', 'function restoreGuide')}
${part('const tutBeaconGroup =','function firstVisitHint')}
${part('function updateTutorial(dt)', '// Proximity preview')}
for (guideReview of [true,false]) {
  couriers[0].upgradePad=guideReview?null:{x:5.55,z:2.25,cost:10};
  for(tutStepIdx=0;tutStepIdx<=8;tutStepIdx++){
    hideTutorialArrows();
    updateTutorial(0.016);
    assert.ok(tutBeaconGroup.visible && tutPointer.visible && tutPathChevrons.some(c=>c.wrap.visible), 'step '+tutStepIdx);
    assert.ok(Number.isFinite(tutPointer.position.x));
  }
}
`);
run(THREE,assert);
console.log('PASS: 9 steps, first run and replay');
