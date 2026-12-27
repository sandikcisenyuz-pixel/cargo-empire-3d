import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as THREE from '../lib/three.module.min.js';
const src = readFileSync('src/game.js','utf8');
const part = (a,b) => src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const run = new Function('THREE','assert', `
const scene = new THREE.Scene(), player = new THREE.Group();
player.position.set(-10,0,12);
const dropCounter={x:0,z:0,items:[]}, RECEPTION_ZONE={x:0,z:-1}, CASH_DESK={amount:0};
const couriers=[{homeX:4,homeZ:6,tier:1}], state={cash:500,carry:[],clerkUnlocked:true,conveyorUnlocked:true,helperUnlocked:true}, userSettings={lang:'tr'};
const clerkUpgradePad={x:1,z:5,cost:20}, conveyorBuildPad={x:2,z:6,cost:20}, helperUpgradePad={x:3,z:7,cost:20};
let tutStepIdx=0, guideReview=true, tutDone=false, playerIsMoving=false, elapsed=1, _lastTutRenderKey='';
const tutCardEl={style:{},classList:{add(){},remove(){},toggle(){}}},btnTutSkip={style:{}},tutProgFillEl={style:{}};
const tutBadgeEl={},tutTitleEl={},tutDescEl={},cashPillEl={},setText=(el,text)=>el.text=text,setTutGlow=()=>{};
${part('const guidePoint =','const lastGuideStep')}
const lastGuideStep=8;
let guideIdle=0,guideLastAction='';
const PAD_RADIUS=.95, LOAD_RADIUS=2.1, _isRestoringSave=false;
const playTone=()=>{},requestAnimationFrame=fn=>fn(),saveEmpireProgress=()=>{},isEarlyOnboardingActive=()=>!guideReview;
function finishTutorial(){tutDone=true;hideTutorialArrows()}
${part('function guideVisitOnly(', 'function restoreGuide')}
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
guideReview=true;
tutStepIdx=0;
guideEvent(0);
for(let step=1;step<=8;step++){
  updateTutorial(.016);
  assert.equal(tutBadgeEl.text,(step+1)+' / 9');
  const dest=guideTask().target.clone();
  assert.deepEqual(tutBeaconGroup.position,dest);
  player.position.copy(dest);
  updateTutorial(.016);
  if(step<8){
    assert.equal(tutStepIdx,step+1);
    assert.equal(tutBadgeEl.text,(step+2)+' / 9');
    assert.deepEqual(tutBeaconGroup.position,guideTask().target);
  }
}
assert.ok(tutDone && !tutPointer.visible && !tutBeaconGroup.visible);
tutDone=false;
state.clerkUnlocked=state.conveyorUnlocked=state.helperUnlocked=false;
couriers[0].tier=0;
for(let step=1;step<=8;step++){
  tutStepIdx=step;
  player.position.copy(guideTask().target);
  updateTutorial(.016);
  assert.equal(tutStepIdx,step,'wait for action');
  guideEvent(step);
  if(step<8) assert.equal(tutStepIdx,step+1);
}
assert.ok(tutDone);
`);
run(THREE,assert);
console.log('PASS: 9 steps, first run and replay');
