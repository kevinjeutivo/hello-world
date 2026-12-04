#!/usr/bin/env node
'use strict';
// tests/header-stack-563.test.js -- build 563.
//
// Bug fixed: a vertical gap above the tab bar on the Ticker and Options tabs. `.nav-tabs`
// had its own `position:sticky; top:94px` INSIDE #sticky-chrome, which is already sticky.
// A nested sticky element can only move within the free space left in its container, so the
// only thing that rule could do was slide the tab bar down onto the ticker strip whenever the
// header stack was short (one-line market banner, no VIX badge) and the strip was showing.
//
// This is a CSS/markup change, and layout cannot be rendered in this test environment, so these
// are source guards on the real shipped files. The visual result is confirmed on a device.
// Usage: node tests/header-stack-563.test.js

const fs=require('fs');
const path=require('path');
const assert=require('assert');

const ROOT=path.join(__dirname,'..');
const src=p=>fs.readFileSync(path.join(ROOT,p),'utf8');
const CSS=src('app.css'), HTML=src('index.html');

let pass=0,fail=0;
function test(name,fn){
  try{ fn(); pass++; console.log('  ok  --',name); }
  catch(e){ fail++; console.log('FAIL  --',name); console.log('      '+(e&&e.stack?e.stack.split('\n').slice(0,3).join('\n      '):e)); }
}
function rule(selector){
  // The declaration block of the first rule that is exactly `selector{...}`.
  const i=CSS.indexOf('\n'+selector+'{');
  assert.ok(i>=0,selector+' rule not found');
  const start=CSS.indexOf('{',i), end=CSS.indexOf('}',start);
  return CSS.slice(start+1,end);
}

console.log('\n== .nav-tabs must not position itself ==');
test('no position:sticky and no top offset on .nav-tabs',()=>{
  const r=rule('.nav-tabs');
  assert.ok(!/position\s*:\s*sticky/.test(r),'.nav-tabs is sticky again: '+r);
  assert.ok(!/(^|;)\s*top\s*:/.test(r),'.nav-tabs has a top offset again: '+r);
  assert.ok(!/94px/.test(r));
});
test('keeps position:relative so its z-index still applies, and keeps z-index 99',()=>{
  const r=rule('.nav-tabs');
  assert.ok(/position\s*:\s*relative/.test(r),r); assert.ok(/z-index\s*:\s*99/.test(r),r);
});
test('the rest of the tab bar styling is intact (flex row, horizontal scroll, border)',()=>{
  const r=rule('.nav-tabs');
  assert.ok(/display\s*:\s*flex/.test(r)); assert.ok(/overflow-x\s*:\s*auto/.test(r)); assert.ok(/border-bottom\s*:/.test(r));
});

console.log('\n== The header container still pins the whole stack ==');
test('#sticky-chrome is sticky at top:0 with a high z-index',()=>{
  const m=/<div id="sticky-chrome" style="([^"]*)"/.exec(HTML);
  assert.ok(m,'#sticky-chrome not found'); assert.ok(/position:sticky/.test(m[1]),m[1]); assert.ok(/top:0/.test(m[1]),m[1]);
  assert.ok(/z-index:200/.test(m[1]),m[1]);
});
test('markup order inside it: header, then tab bar, then the ticker strip (context bar)',()=>{
  const chrome=HTML.indexOf('<div id="sticky-chrome"');
  const header=HTML.indexOf('<div class="header">',chrome);
  const nav=HTML.indexOf('<div class="nav-tabs">',chrome);
  const ctxBar=HTML.indexOf('<div id="context-bar"',chrome);
  assert.ok(chrome>=0&&header>chrome&&nav>header&&ctxBar>nav,[chrome,header,nav,ctxBar].join(','));
});
test('no other rule re-introduces a sticky offset on the tab bar',()=>{
  assert.ok(!/\.nav-tabs[^{]*\{[^}]*position\s*:\s*sticky/.test(CSS));
  assert.ok(!/class="nav-tabs"[^>]*style="[^"]*(sticky|top:)/.test(HTML));
});
test('the market banner is unchanged (still sticky at top:0, inside the container)',()=>{
  const r=rule('#market-status-banner');
  assert.ok(/position\s*:\s*sticky/.test(r)); assert.ok(/top\s*:\s*0/.test(r));
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
