import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const root=path.dirname(fileURLToPath(import.meta.url));
const distDir=path.resolve(root,'../dist');
const catalog=JSON.parse(readFileSync(new URL('../data/army-composition.json',import.meta.url)));
const armies=JSON.parse(readFileSync(new URL('../data/armies.json',import.meta.url)));
const portraits=JSON.parse(readFileSync(new URL('../dist/portraits.json',import.meta.url)));
const ctx=vm.createContext({});vm.runInContext(readFileSync(new URL('../dist/army-composition.js',import.meta.url),'utf8'),ctx);
test('all armies have complete valid composition and distinct artwork paths',()=>{
 assert.equal(new Set(Object.values(catalog.armies).map(a=>a.image)).size,armies.length);
 for(const army of armies){const roster=catalog.armies[army.id].composition;assert.equal(new Set(roster.map(e=>e.unitId)).size,roster.length);for(const entry of roster)assert.ok(catalog.units[entry.unitId]);const base=roster.filter(e=>!catalog.units[e.unitId].requires);assert.equal(base.reduce((n,e)=>n+e.weight,0),100);}
});
test('all army, unit (including hidden) and portrait artwork files exist in dist',()=>{
 for(const [id,a] of Object.entries(catalog.armies))assert.ok(existsSync(path.join(distDir,a.image.replace(/^\//,''))),`missing army image for ${id}: ${a.image}`);
 for(const [id,u] of Object.entries(catalog.units))assert.ok(existsSync(path.join(distDir,u.image.replace(/^\//,''))),`missing unit image for ${id}: ${u.image}`);
 for(const [id,p] of Object.entries(portraits))assert.ok(existsSync(path.join(distDir,p.file.replace(/^\//,''))),`missing portrait for ${id}: ${p.file}`);
});
test('composition conserves total soldiers across casualties and rounding',()=>{
 for(const army of armies)for(const total of [0,1,3,17,7999,army.men]){const rows=ctx.armyComposition(total,catalog.armies[army.id].composition);assert.equal(rows.reduce((n,r)=>n+r.men,0),total);assert.ok(rows.every(r=>Number.isInteger(r.men)&&r.men>=0));}
});

test('step3: hidden unit percentage rounds cleanly to at most 1 decimal place',()=>{
  const rows=ctx.armyComposition(10000,[{unitId:'shield',weight:25},{unitId:'pike',weight:25},{unitId:'musket',weight:30},{unitId:'artillery',weight:10},{unitId:'cavalry',weight:10},{unitId:'rocket',weight:8},{unitId:'grenadier',weight:8}]);
  for(const r of rows){
    const decimals=String(r.percent).split('.')[1]||'';
    assert.ok(decimals.length<=1,`expected <=1 decimal digit, got ${r.percent}`);
  }
});
