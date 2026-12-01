const fs=require('node:fs');
const path=require('node:path');
const {Pool}=require('pg');
async function main(){
  if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL is missing');
  const expected=process.argv[2];
  if(expected&&process.env.NEON_PROJECT_ID!==expected)throw new Error('Database target mismatch; no changes made');
  const pool=new Pool({connectionString:process.env.DATABASE_URL,max:1,connectionTimeoutMillis:15000});
  try{
    const before=(await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")).rows;
    if(before.some(t=>!t.table_name.startsWith('n2k_')))throw new Error('Unexpected existing tables; migration stopped');
    await pool.query(fs.readFileSync(path.join(__dirname,'../nonstop-schema.sql'),'utf8'));
    const result=await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'n2k_%' ORDER BY table_name");
    console.log(JSON.stringify({migrated:true,tables:result.rows.map(x=>x.table_name),credentials:'hidden'}));
  }finally{await pool.end();}
}
main().catch(e=>{console.error(e.message.replace(/postgres(?:ql)?:\/\/[^\s]+/g,'[hidden database URL]'));process.exit(1);});
