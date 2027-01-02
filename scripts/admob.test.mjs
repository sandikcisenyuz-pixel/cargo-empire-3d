import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { buildSync } from 'esbuild';

// Bundle the actual SDK and Capacitor proxies. Only the iOS message transport is simulated.
const swift = readFileSync('node_modules/@capacitor-community/admob/ios/Sources/AdMobPlugin/AdMobPlugin.swift','utf8');
const methods = Array.from(swift.matchAll(/CAPPluginMethod\(name: "([^"]+)", returnType: CAPPluginReturnPromise/g), m => m[1]);
const bundle = demo => buildSync({
  define: { INTERNAL_DEMO: String(demo) },
  stdin: { contents: "export {CrazySDK} from './src/sdk.js'; export {getAdDiagnostics} from './src/capacitor-bridge.js'", resolveDir: process.cwd() },
  platform:'browser', format:'iife', globalName:'api', bundle:true, write:false,
}).outputFiles[0].text;

const source = bundle(false);
async function simulate(overrides = {}, native = true, code = source) {
  const calls = [], timers = new Map();
  const transport = {
    requestConsentInfo: () => ({canRequestAds:true, status:'NOT_REQUIRED'}),
    trackingAuthorizationStatus: () => ({status:'denied'}),
    ...overrides,
  };
  const context = {
    webkit: native ? {messageHandlers:{bridge:{}}} : undefined,
    location:{search:''}, URLSearchParams, performance, addEventListener(){},
    localStorage:{getItem(){return null},setItem(){}},
    console: {info(){},warn(){},log(){},error:console.error},
    setTimeout(fn, ms){timers.set(fn,ms);return fn},
    clearTimeout(id){timers.delete(id)},
    Capacitor:{
      isNativePlatform:()=>native,
      PluginHeaders: Object.entries({AdMob:methods,App:['getState'],StatusBar:['hide'],Haptics:['selectionStart']}).map(([name,names])=>({
        name,methods:[...names.map(name=>({name,rtype:'promise'})),{name:'addListener',rtype:'callback'}]
      })),
      nativeCallback(){return '1'},
      async nativePromise(plugin,method,options){
        if(plugin!=='AdMob')return {};
        calls.push({method,options});
        return transport[method]?.(options) ?? {};
      },
    },
  };
  context.window=context;
  vm.runInNewContext(code,context);
  const {CrazySDK:sdk,getAdDiagnostics:stats}=context.api;
  async function fire(ms){
    const fn=[...timers.keys()].find(f=>timers.get(f)===ms);
    assert.ok(fn,'Expected timer '+ms+'ms. Active: '+[...timers.values()]);
    timers.delete(fn);fn();
    await new Promise(resolve=>setImmediate(resolve));
  }
  await sdk.init();
  if(native)await fire(900);
  return {sdk,stats,fire,calls,timers};
}
test('iOS launch reaches both native load calls even with ATT denied',async()=>{
  const {calls,sdk,stats}=await simulate();
  assert.equal(sdk.adsAvailable,true);
  const ids=calls.filter(x=>x.method.startsWith('prepare')).map(x=>{
    assert.equal(x.options.npa,true);
    assert.equal(x.options.isTesting,false);
    return x.options.adId;
  });
  assert.deepEqual(ids,['ca-app-pub-4162460203428290/4862001206','ca-app-pub-4162460203428290/9279987276']);
  assert.equal(stats().rewarded.status,'loaded');
});
test('temporary init failure retries without foreground transition',async()=>{
  let n=0;
  const {fire,stats}=await simulate({initialize(){if(!n++)throw Error('offline')}});
  assert.equal(stats().rewarded.attempts,0);
  await fire(8000);
  assert.equal(stats().ready,true);
  assert.equal(stats().initError,null);
  assert.equal(stats().interstitial.attempts,1);
});
test('both load failures retry independently and back off',async()=>{
  let n=0,m=0;
  const {fire,stats}=await simulate({
    prepareRewardVideoAd(){if(n++<2)throw Error('no fill')},
    prepareInterstitial(){if(!m++)throw Error('offline')},
  });
  assert.equal(stats().rewarded.retry,true);
  assert.equal(stats().interstitial.retry,true);
  await fire(4000);await fire(5000);await fire(8000);
  assert.equal(stats().rewarded.status,'loaded');
  assert.equal(stats().interstitial.status,'loaded');
  assert.equal(stats().rewarded.retry,false);
});
test('UMP blocked: no ATT, init, load or automatic re-prompt',async()=>{
  const {calls,timers}=await simulate({requestConsentInfo:()=>({canRequestAds:false})});
  assert.deepEqual(calls.map(x=>x.method),['requestConsentInfo']);
  assert.ok(![...timers.values()].includes(8000));
});
test('UMP timeout: no ad requests until an affirmative result',async()=>{
  let n=0;
  const {calls,fire,stats}=await simulate({requestConsentInfo:()=>!n++?new Promise(()=>{}):{canRequestAds:true}});
  await fire(10000);
  assert.deepEqual(calls.map(x=>x.method),['requestConsentInfo']);
  await fire(8000);
  assert.equal(stats().rewarded.attempts,1);
});
test('no native requests on web',async()=>{
  const {calls}=await simulate({},false);
  assert.equal(calls.length,0);
});
test('a failed debt rescue retries the same unit, not the ordinary reward',async()=>{
  const unit='ca-app-pub-4162460203428290/8158477297';
  let count=0;
  const {sdk,calls,fire}=await simulate({prepareRewardVideoAd({adId}){
    if(adId===unit && !count++)throw Error('no fill');
  }});
  const reason=await new Promise(resolve=>sdk.requestRewardedAd(assert.fail,resolve,{placement:'debtRescue'}));
  assert.equal(reason,'unfilled');
  await fire(4000);
  assert.equal(count,2);
  assert.equal(calls.at(-1).options.adId,unit);
});
test('restart load failure retries the restart placement',async()=>{
  const unit='ca-app-pub-4162460203428290/5179208743';
  let count=0;
  const {sdk,calls,fire}=await simulate({prepareInterstitial({adId}){
    if(adId===unit && !count++)throw Error('offline');
  }});
  await new Promise(resolve=>sdk.requestMidgameAd(resolve,{placement:'restart'}));
  await fire(5000);
  assert.equal(count,2);
  assert.equal(calls.at(-1).options.adId,unit);
});
test('consent errors cannot start the SDK or load ads',async()=>{
  for(const requestConsentInfo of [()=>({}),()=>{throw Error('offline')}]){
    const {calls,stats}=await simulate({requestConsentInfo});
    assert.deepEqual(calls.map(x=>x.method),['requestConsentInfo']);
    assert.equal(stats().consent,'pending');
  }
});

test('native ad buttons distinguish blocked, retrying and ready states',async()=>{
  const blocked=await simulate({requestConsentInfo:()=>({canRequestAds:false})});
  assert.equal(blocked.sdk.adStartupStatus(),'blocked');
  let n=0;
  const pending=await simulate({requestConsentInfo(){if(!n++)throw Error('offline');return {canRequestAds:true}}});
  assert.equal(pending.sdk.adStartupStatus(),'consentRetry');
  await pending.fire(8000);
  assert.equal(pending.sdk.adStartupStatus(),'ready');
  const failed=await simulate({initialize(){throw Error('offline')}});
  assert.equal(failed.sdk.adStartupStatus(),'sdkRetry');
  assert.equal((await simulate({},false)).sdk.adStartupStatus(),'web');
});

test('internal build exclusively requests Google demo units and exposes load status', async()=>{
 const {calls,sdk}=await simulate({},true,bundle(true));
 assert.deepEqual(calls.filter(c=>c.method.startsWith('prepare')).map(c=>c.options.adId),['ca-app-pub-3940256099942544/1712485313','ca-app-pub-3940256099942544/4411468910']);
 assert.match(sdk.adDiagnosticLabel(),/R loaded.*I loaded/);
});

test('UMP errors retain native code and retry without bypassing consent',async()=>{
 let n=0;
 const {calls,sdk,fire}=await simulate({requestConsentInfo(){if(!n++)throw Error('UMP INFO 3');return {canRequestAds:true}}},true,bundle(true));
 assert.equal(sdk.adDiagnosticLabel(),'UMP INFO 3');
 assert.equal(calls.length,1);
 await fire(8000);
 assert.equal(sdk.adStartupStatus(),'ready');
});
