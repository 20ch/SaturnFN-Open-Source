'use strict';
const {read,schema}=require('./usmap');
let cached,generation=-1;function mapping(reader){if(reader?.mappings)return reader.mappings;const next=require('./runtime').current().generation;if(next!==generation){cached=read();generation=next}return cached}
class Reader{constructor(b,names,p=0,mappings){this.b=b;this.names=names;this.p=p;this.mappings=mappings;} u8(){const n=this.b.readUInt8(this.p);this.p++;return n} u16(){const n=this.b.readUInt16LE(this.p);this.p+=2;return n} i32(){const n=this.b.readInt32LE(this.p);this.p+=4;return n} u32(){const n=this.b.readUInt32LE(this.p);this.p+=4;return n} float(){const n=this.b.readFloatLE(this.p);this.p+=4;return n} name(){const i=this.u32()&0x3fffffff,n=this.u32();if(this.names[i]===undefined)throw Error('bad name '+i+' @'+(this.p-8));return this.names[i]+(n?'_'+(n-1):'')} str(){const n=this.i32(),s=n<0?this.b.toString('utf16le',this.p,this.p-n*2-2):this.b.toString('utf8',this.p,this.p+n-1);this.p+=n<0?-n*2:n;return s} }
function zero(t){if(['ArrayProperty','SetProperty','MapProperty'].includes(t.type))return[];if(t.type==='StructProperty')return{};if(t.type==='NameProperty')return'None';if(t.type==='UInt64Property')return'0x0000000000000000';return 0}

const materialInputStructs=new Set(['ScalarMaterialInput','ColorMaterialInput','VectorMaterialInput','Vector2MaterialInput','ExpressionInput','MaterialAttributesInput']);
function materialInput(r,type){
  const out={OutputIndex:r.i32(),InputName:r.name(),Mask:r.i32(),MaskR:r.i32(),MaskG:r.i32(),MaskB:r.i32(),MaskA:r.i32(),ExpressionName:r.name()};
  if(type==='ExpressionInput'||type==='MaterialAttributesInput')return out;
  out.UseConstant=!!r.i32();
  if(type==='ScalarMaterialInput')out.Constant=r.float();
  else if(type==='ColorMaterialInput')out.Constant={b:r.u8(),g:r.u8(),r:r.u8(),a:r.u8()};
  else if(type==='VectorMaterialInput')out.Constant={x:r.float(),y:r.float(),z:r.float()};
  else out.Constant={x:r.float(),y:r.float()};
  return out;
}
function value(r,t){switch(t.type){case'BoolProperty':return !!r.u8();case'ByteProperty':return r.u8();case'EnumProperty':{let v=value(r,t.inner);return mapping(r).enums[t.enum]?.[v]??v}case'IntProperty':case'ObjectProperty':return r.i32();case'UInt16Property':return r.u16();case'FloatProperty':return r.float();case'NameProperty':return r.name();case'SoftObjectProperty':case'SoftClassProperty':return{assetPathName:r.name(),subPathString:r.str()};case'StrProperty':return r.str();case'ArrayProperty':{let n=r.i32();if(n<0||n>100000)throw Error('bad array '+n+' @'+(r.p-4));return Array.from({length:n},()=>value(r,t.inner))}case'SetProperty':{let removed=Array.from({length:r.i32()},()=>value(r,t.inner)),n=r.i32();if(n<0||n>100000)throw Error('bad set count');let entries=Array.from({length:n},()=>value(r,t.inner));Object.defineProperty(entries,'removed',{value:removed});return entries}case'MapProperty':{let removed=Array.from({length:r.i32()},()=>value(r,t.inner)),n=r.i32();if(n<0||n>100000)throw Error('bad map count');let entries=Array.from({length:n},()=>({key:value(r,t.inner),value:value(r,t.value)}));Object.defineProperty(entries,'removed',{value:removed});return entries}case'UInt64Property':{const v=r.b.readBigUInt64LE(r.p);r.p+=8;return'0x'+v.toString(16).padStart(16,'0')}case'StructProperty':{if(materialInputStructs.has(t.struct))return materialInput(r,t.struct);if(t.struct==='SmartName')return r.name();if(['Vector','Rotator'].includes(t.struct))return{x:r.float(),y:r.float(),z:r.float()};if(t.struct==='Vector2D')return{x:r.float(),y:r.float()};if(t.struct==='LinearColor')return{r:r.float(),g:r.float(),b:r.float(),a:r.float()};if(t.struct==='Quat')return{x:r.float(),y:r.float(),z:r.float(),w:r.float()};if(t.struct==='Color')return{b:r.u8(),g:r.u8(),r:r.u8(),a:r.u8()};if(t.struct==='Guid'){let s=r.b.subarray(r.p,r.p+16).toString('hex');r.p+=16;return s}if(t.struct==='RichCurveKey'){return {InterpMode:r.u8(),TangentMode:r.u8(),TangentWeightMode:r.u8(),Time:r.float(),Value:r.float(),ArriveTangent:r.float(),LeaveTangent:r.float(),ArriveTangentWeight:r.float(),LeaveTangentWeight:r.float()}}return props(r,t.struct)}default:throw Error('unknown value '+JSON.stringify(t)+' @'+r.p)}}
function props(r,name){
  const fields=schema(mapping(r),name),frags=[];
  // Unversioned schemas expand a static array into repeated property names.
  // Preserve each declared slot, including omitted and zero-valued elements.
  const counts=new Map(),slots=new Map();
  for(let i=0;i<fields.length;i++)if(fields[i]){
    const fieldName=fields[i].name;slots.set(i,counts.get(fieldName)||0);
    counts.set(fieldName,(counts.get(fieldName)||0)+1);
  }
  let zcount=0;
  for(;;){let h=r.u16(),f={skip:h&127,zero:!!(h&128),num:h>>9};frags.push(f);if(f.zero)zcount+=f.num;if(h&256)break}
  let zp=0,mask;
  if(zcount){let n=zcount<=8?1:zcount<=16?2:Math.ceil(zcount/32)*4;mask=r.b.subarray(r.p,r.p+n);r.p+=n}
  let idx=0,out={};
  for(const f of frags){
    idx+=f.skip;
    for(let j=0;j<f.num;j++,idx++){
      const field=fields[idx];if(!field)throw Error('bad schema '+name+' index'+idx);
      const iszero=f.zero&&!!(mask[zp>>3]&(1<<(zp&7)));if(f.zero)zp++;
      try{
        const result=iszero?zero(field):value(r,field);
        if(counts.get(field.name)>1){
          if(!Object.hasOwn(out,field.name))Object.defineProperty(out,field.name,{value:[],enumerable:true,writable:true,configurable:true});
          out[field.name][slots.get(idx)]=result;
        }else Object.defineProperty(out,field.name,{value:result,enumerable:true,writable:true,configurable:true});
      }catch(e){throw Error(name+'.'+field.name+': '+e.message)}
    }
  }
  return out;
}
module.exports={Reader,props,value,get mappings(){return mapping()}};
