import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { parse } from 'cookie';
import { createHash, randomBytes } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import nodemailer from 'nodemailer';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { add, one, patch } from './store.mjs';
const {JWT_SECRET,APP_URL,SMTP_URL,GOOGLE_CLIENT_ID}=process.env;
if (process.env.MONGO_URL && (!JWT_SECRET || JWT_SECRET.length<32)) throw new Error('Set JWT_SECRET to at least 32 characters when using MongoDB.');
if (SMTP_URL && !APP_URL) throw new Error('Set APP_URL for verification and reset emails.');
const secret=JWT_SECRET || randomBytes(48).toString('hex');
const secure=APP_URL?.startsWith('https://') || false;
const opts={httpOnly:true,sameSite:'lax',secure,path:'/'};
const hash=value=>createHash('sha256').update(value).digest('hex');
const publicUser=u=>({_id:u._id,name:u.name,email:u.email,avatar:u.avatar || '',publicStatus:u.publicStatus || false,verified:!!u.verified});
const email=z.email().max(254).transform(v=>v.toLowerCase());
const password=z.string().min(8).refine(v=>Buffer.byteLength(v,'utf8')<=72,'Password exceeds 72 bytes');
const mailer=SMTP_URL?nodemailer.createTransport(SMTP_URL):null;
const google=GOOGLE_CLIENT_ID?new OAuth2Client(GOOGLE_CLIENT_ID):null;
const issue=async(res,u)=>{
  const refresh=randomBytes(32).toString('hex');
  const expires=new Date(Date.now()+7*86400000);
  await add('tokens',{_id:hash(refresh),userId:u._id,kind:'refresh',expires,used:false});
  res.cookie('ta_access',jwt.sign({sub:u._id,session:hash(refresh)},secret,{expiresIn:'15m',issuer:'thinkarena',algorithm:'HS256'}),{...opts,maxAge:900000});
  res.cookie('ta_refresh',refresh,{...opts,maxAge:7*86400000});
};
export async function actor(headers) {
  try {
    const token=parse(headers.cookie || '').ta_access;
    const claims=jwt.verify(token,secret,{issuer:'thinkarena',algorithms:['HS256']});
    const session=await one('tokens',{_id:claims.session,kind:'refresh',used:false});
    return session && session.userId===claims.sub ? claims.sub : null;
  } catch { return null; }
}
export const protect=async(req,res,next)=>{
  req.uid=await actor(req.headers);
  if (!req.uid) return res.status(401).json({error:'Sign in to continue.'});
  next();
};
async function createLink(user, kind) {
  if (!mailer) return;
  const token=randomBytes(32).toString('hex');
  await add('tokens',{_id:hash(token),userId:user._id,kind,expires:new Date(Date.now()+3600000),used:false});
  const url=new URL(kind==='reset'?'/reset':'/verify',APP_URL);
  url.searchParams.set('token',token);
  await mailer.sendMail({from:process.env.MAIL_FROM || 'ThinkArena <noreply@thinkarena.local>',to:user.email,subject:kind==='reset'?'Reset your ThinkArena password':'Verify your ThinkArena email',text:'ThinkArena · Think. Debate. Learn.\n\nOpen this one-time link within one hour:\n'+url.href});
}
async function consume(value,kind) {
  if (!value || typeof value!=='string' || !/^[a-f0-9]{64}$/.test(value)) return null;
  const token=await one('tokens',{_id:hash(value),kind,used:false});
  if (!token || new Date(token.expires)<=new Date()) return null;
  return patch('tokens',{_id:token._id,kind,used:false},{used:true});
}
export function authRoutes(app) {
  app.use('/api/auth',rateLimit({windowMs:60000,limit:35,standardHeaders:'draft-8',legacyHeaders:false,handler:(_req,res)=>res.status(429).json({error:'Too many attempts. Try again in a minute.'})}));
  app.get('/api/auth/options',(_req,res)=>res.json({googleClientId:GOOGLE_CLIENT_ID || '',emailEnabled:!!mailer}));
  app.post('/api/auth/signup',async(req,res)=>{
    const input=z.object({email,password,name:z.string().trim().min(2).max(60)}).parse(req.body);
    const user=await add('users',{email:input.email,name:input.name,passwordHash:await bcrypt.hash(input.password,12),verified:!mailer,publicStatus:false});
    if (mailer) {
      await createLink(user,'verify');
      return res.json({verificationRequired:true});
    }
    await issue(res,user); res.json(publicUser(user));
  });
  app.post('/api/auth/login',async(req,res)=>{
    const input=z.object({email,password}).parse(req.body);
    const user=await one('users',{email:input.email});
    if (!user?.passwordHash || !await bcrypt.compare(input.password,user.passwordHash)) return res.status(401).json({error:'Invalid email or password.'});
    if (!user.verified) {
      await createLink(user,'verify');
      return res.status(403).json({error:'Verify your email. A new link was sent.'});
    }
    await issue(res,user); res.json(publicUser(user));
  });
  app.post('/api/auth/google',async(req,res)=>{
    if (!google) return res.status(503).json({error:'Google sign-in is unavailable.'});
    const {credential}=z.object({credential:z.string().min(30).max(8000)}).parse(req.body);
    let profile;
    try {profile=(await google.verifyIdToken({idToken:credential,audience:GOOGLE_CLIENT_ID})).getPayload();}
    catch {return res.status(401).json({error:'Invalid Google credential.'});}
    if (!profile?.email_verified || !profile.email) return res.status(401).json({error:'Google email is unverified.'});
    const address=profile.email.toLowerCase();
    let user=await one('users',{email:address});
    if (user && user.googleSub!==profile.sub) return res.status(409).json({error:'This email has a different sign-in method.'});
    if (!user) user=await add('users',{email:address,name:(profile.name || address.split('@')[0]).slice(0,60),avatar:profile.picture || '',googleSub:profile.sub,verified:true,publicStatus:false});
    await issue(res,user); res.json(publicUser(user));
  });
  app.post('/api/auth/refresh',async(req,res)=>{
    const token=await consume(parse(req.headers.cookie || '').ta_refresh,'refresh');
    if (!token) return res.status(401).json({error:'Sign in again.'});
    const user=await one('users',{_id:token.userId});
    if (!user) return res.status(401).json({error:'Sign in again.'});
    await issue(res,user); res.json(publicUser(user));
  });
  app.post('/api/auth/logout',async(req,res)=>{
    await consume(parse(req.headers.cookie || '').ta_refresh,'refresh');
    for (const name of ['ta_access','ta_refresh']) res.clearCookie(name,opts);
    res.json({ok:true});
  });
  app.post('/api/auth/forgot',async(req,res)=>{
    const {email:address}=z.object({email}).parse(req.body);
    if (!mailer) return res.status(503).json({error:'Password reset requires configured email delivery.'});
    const user=await one('users',{email:address});
    if (user?.passwordHash && user.verified) await createLink(user,'reset');
    res.json({ok:true});
  });
  app.post('/api/auth/verify',async(req,res)=>{
    const token=await consume(req.body?.token,'verify');
    if (!token) return res.status(400).json({error:'This link is expired or invalid.'});
    await patch('users',{_id:token.userId},{verified:true});
    res.json({ok:true});
  });
  app.post('/api/auth/reset',async(req,res)=>{
    const input=z.object({password,token:z.string().length(64)}).parse(req.body);
    const token=await consume(input.token,'reset');
    if (!token) return res.status(400).json({error:'This link is expired or invalid.'});
    await patch('users',{_id:token.userId},{passwordHash:await bcrypt.hash(input.password,12)});
    for (const refresh of await listActive(token.userId)) await patch('tokens',{_id:refresh._id,used:false},{used:true});
    res.json({ok:true});
  });
  app.get('/api/me',protect,async(req,res)=>res.json(publicUser(await one('users',{_id:req.uid}))));
  app.patch('/api/me',protect,async(req,res)=>{
    const data=z.object({name:z.string().trim().min(2).max(60),avatar:z.union([z.literal(''),z.url({protocol:/^https$/}).max(500)]),publicStatus:z.boolean()}).parse(req.body);
    res.json(publicUser(await patch('users',{_id:req.uid},data)));
  });
}
import { list } from './store.mjs';
const listActive = uid => list('tokens',{userId:uid,kind:'refresh',used:false},10000);
