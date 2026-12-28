const express=require("express"),session=require("express-session"),bcrypt=require("bcryptjs"),
Database=require("better-sqlite3"),multer=require("multer"),path=require("path"),fs=require("fs"),crypto=require("crypto");
const app=express();app.set("trust proxy",1);
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,"data"),UPLOAD=path.join(DATA,"uploads");
fs.mkdirSync(UPLOAD,{recursive:true});
const db=new Database(path.join(DATA,"ali.db"));db.pragma("journal_mode=WAL");
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,email TEXT UNIQUE NOT NULL,hash TEXT NOT NULL,created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY,user_id INTEGER,role TEXT,content TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);`);
app.use(express.json({limit:"18mb"}));
app.use(session({name:"ali.sid",secret:process.env.SESSION_SECRET||"CHANGE_ME_LONG_RANDOM_SECRET",resave:false,saveUninitialized:false,cookie:{httpOnly:true,sameSite:"lax",secure:"auto",maxAge:7*864e5}}));
app.use(express.static(path.join(__dirname,"public")));
const storage=multer.diskStorage({destination:UPLOAD,filename:(req,file,cb)=>cb(null,crypto.randomUUID()+path.extname(file.originalname).slice(0,10))});
const upload=multer({storage,limits:{fileSize:100*1024*1024,files:5}});
const auth=(req,res,next)=>req.session.uid?next():res.status(401).json({error:"سجّل الدخول أولاً"});
app.get("/api/status",(q,s)=>s.json({loggedIn:!!q.session.uid,email:q.session.email||null}));
app.post("/api/register",async(q,s)=>{let email=String(q.body.email||"").trim().toLowerCase(),pw=String(q.body.password||"");
if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email))return s.status(400).json({error:"البريد الإلكتروني غير صحيح"});
if(process.env.ALLOWED_EMAIL && email!==process.env.ALLOWED_EMAIL.trim().toLowerCase())return s.status(403).json({error:"التسجيل مغلق لهذا البريد. استخدم البريد المسموح به من إعدادات المالك."});
if(pw.length<8)return s.status(400).json({error:"كلمة المرور يجب أن تكون 8 أحرف على الأقل"});
try{let hash=await bcrypt.hash(pw,12),r=db.prepare("INSERT INTO users(email,hash) VALUES(?,?)").run(email,hash);q.session.uid=r.lastInsertRowid;q.session.email=email;s.json({ok:true,email})}catch(e){s.status(409).json({error:"هذا البريد مسجل مسبقاً"})}});
app.post("/api/login",async(q,s)=>{let email=String(q.body.email||"").trim().toLowerCase(),u=db.prepare("SELECT * FROM users WHERE email=?").get(email);
if(!u||!(await bcrypt.compare(String(q.body.password||""),u.hash)))return s.status(401).json({error:"بيانات الدخول غير صحيحة"});
q.session.uid=u.id;q.session.email=u.email;s.json({ok:true,email:u.email})});
app.post("/api/logout",(q,s)=>q.session.destroy(()=>s.json({ok:true})));
app.get("/api/history",auth,(q,s)=>s.json(db.prepare("SELECT role,content,created FROM messages WHERE user_id=? ORDER BY id DESC LIMIT 100").all(q.session.uid).reverse()));
app.post("/api/upload",auth,upload.array("files",5),(q,s)=>s.json({files:(q.files||[]).map(f=>({name:f.originalname,type:f.mimetype,size:f.size,url:"/uploads/"+f.filename}))}));
// Only logged-in users can retrieve uploaded files.
app.use("/uploads",auth,express.static(UPLOAD));
app.post("/api/chat",auth,async(q,s)=>{
 const message=String(q.body.message||"").trim(),files=Array.isArray(q.body.files)?q.body.files:[];
 const frames=Array.isArray(q.body.videoFrames)?q.body.videoFrames.slice(0,6):[];
 if(!message&&!files.length&&!frames.length)return s.status(400).json({error:"اكتب رسالة أو أرفق ملفاً"});
 if(!process.env.OPENROUTER_API_KEY)return s.status(503).json({error:"أضف OPENROUTER_API_KEY في Secrets حتى يعمل الذكاء الاصطناعي."});
 let content=[{type:"text",text:message||"حلّل المرفقات وأخبرني بما تراه."}];
 for(const f of files){if(f.type&&f.type.startsWith("image/")&&f.dataUrl)content.push({type:"image_url",image_url:{url:f.dataUrl}});}
 for(const frame of frames)content.push({type:"image_url",image_url:{url:frame}});
 const promptFiles=files.filter(f=>!f.dataUrl).map(f=>`${f.name} (${f.type||"file"})`);
 if(promptFiles.length)content[0].text+="\\nالملفات المرفوعة والمحفوظة: "+promptFiles.join(", ")+". إذا لم تتوفر محتوياتها فلا تدّعِ قراءتها.";
 db.prepare("INSERT INTO messages(user_id,role,content) VALUES(?,?,?)").run(q.session.uid,"user",message+(files.length?"\\n[مرفقات: "+files.map(f=>f.name).join(", ")+"]":""));
 const history=db.prepare("SELECT role,content FROM messages WHERE user_id=? ORDER BY id DESC LIMIT 14").all(q.session.uid).reverse().filter(x=>x.role!=="user"||x.content!==message);
 try{
  const model=process.env.OPENROUTER_MODEL||"openrouter/free";
  const r=await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{"Authorization":"Bearer "+process.env.OPENROUTER_API_KEY,"Content-Type":"application/json","HTTP-Referer":"https://replit.com","X-Title":"ALI AI"},body:JSON.stringify({model,messages:[{role:"system",content:"أنت ALI AI، مساعد عربي ذكي ومتمكن في البرمجة وإنشاء المواقع والتطبيقات وشرح المواضيع. قدّم حلولاً عملية وكوداً كاملاً عند الطلب. كن صريحاً بشأن حدودك ولا تدّع تنفيذ شيء لم تنفذه."},...history,{role:"user",content}],temperature:0.7})});
  const d=await r.json();if(!r.ok)throw new Error(d.error?.message||"AI provider error "+r.status);
  const answer=d.choices?.[0]?.message?.content||"لم يصل رد من النموذج.";
  db.prepare("INSERT INTO messages(user_id,role,content) VALUES(?,?,?)").run(q.session.uid,"assistant",typeof answer==="string"?answer:JSON.stringify(answer));
  s.json({answer,model});
 }catch(e){s.status(502).json({error:"تعذر الحصول على رد من الذكاء الاصطناعي: "+e.message});}
});
app.get("*",(q,s)=>s.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,"0.0.0.0",()=>console.log("ALI AI running on "+PORT));