const read=(obj,path)=>path.split(".").reduce((v,k)=>v==null?undefined:v[k],obj);
const write=(obj,path,value)=>{const keys=path.split(".");let target=obj;for(const k of keys.slice(0,-1)){if(!target[k]||typeof target[k]!=="object")target[k]={};target=target[k];}target[keys[keys.length-1]]=value;};
function make(source,path){const rules=[];let optional=false;const chain=(req,res,next)=>{let value=read(source==="body"?req.body:req.params,path);if(chain._trim&&typeof value==="string"){value=value.trim();write(source==="body"?req.body:req.params,path,value);}if(optional&&(value===undefined||value===null||value===""))return next();for(const rule of rules){const error=rule.check(value);if(error){req._validationErrors=req._validationErrors||[];req._validationErrors.push({field:path,message:error});break;}}next();};const add=(check,message)=>{rules.push({check: v=>check(v)?null:message});return chain;};
chain.optional=()=>{optional=true;return chain;};
chain.trim=()=>{rules.push({check:v=>{if(typeof v!=="string")return "must be a string";return null;}});chain._trim=true;return chain;};
chain.isString=()=>add(v=>typeof v==="string","must be a string");
chain.notEmpty=()=>add(v=>v!==undefined&&v!==null&&String(v).trim().length>0,"must not be empty");
chain.isBoolean=()=>add(v=>typeof v==="boolean"||v==="true"||v==="false","must be a boolean");
chain.isIn=values=>add(v=>values.includes(v),"must be one of: "+values.join(", "));
chain.isFloat=opts=>add(v=>v!==""&&Number.isFinite(Number(v))&&Number(v)>=(opts?.min??-Infinity)&&Number(v)<=(opts?.max??Infinity),"must be a valid number");
chain.isInt=opts=>add(v=>v!==""&&Number.isInteger(Number(v))&&(opts?.min===undefined||Number(v)>=opts.min)&&(opts?.max===undefined||Number(v)<=opts.max)&&(opts?.not===undefined||Number(v)!==opts.not),"must be a valid integer");
chain.isMongoId=()=>add(v=>typeof v==="string"&&/^[a-f0-9]{24}$/i.test(v),"must be a valid MongoDB id");
chain.isLength=opts=>add(v=>typeof v==="string"&&v.length>=(opts?.min??0)&&v.length<=(opts?.max??Infinity),"has invalid length");
chain.isSlug=()=>add(v=>typeof v==="string"&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(v),"must be a valid slug");
chain.matches=regex=>add(v=>typeof v==="string"&&regex.test(v),"has invalid format");
chain.isURL=()=>add(v=>{try{const u=new URL(v);return ["http:","https:"].includes(u.protocol)}catch{return false}},"must be a valid URL");
return chain;}
exports.body=path=>make("body",path);
exports.param=path=>make("param",path);
