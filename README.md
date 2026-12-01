# SupaPulse — Supabase Auto-Trigger, Edge Functions & Realtime Monitor

ระบบกระตุ้นการทำงานของ **Supabase** อัตโนมัติด้วย **Edge Functions** และ **Database Triggers** พร้อมแดชบอร์ดจัดการการแจ้งเตือนแบบเรียลไทม์ กราฟสถิติรายวันแยกตามฐานข้อมูล และบันทึก Log สถานะการทำงาน

## ความสามารถหลัก (Features)

- **Multi-Project Supabase Trigger Manager**: เพิ่มและจัดการฐานข้อมูล Supabase ได้หลายโปรเจคพร้อมกัน เก็บชื่อโปรเจค รายละเอียดการทำงาน อีเมลโปรเจค URL และ API Key ที่เข้ารหัสด้วย **AES-256-GCM** บนเซิร์ฟเวอร์
- **Auto Scheduler & Manual Trigger**: ตั้งเวลากระตุ้นอัตโนมัติรายโปรเจค (REST Heartbeat, Edge Function, RPC Function, หรือ Edge Function + DB Check) เพื่อป้องกันฐานข้อมูลเข้าสู่สถานะ Pause
- **Real-time Notifications (WebSocket)**: แจ้งเตือนสถานะการทำงานทันทีผ่าน WebSocket พร้อมระบบปรับแต่งการแจ้งเตือน (เสียงเตือน, Toast, Browser Notification, เกณฑ์ความหน่วง ms, และ Webhook Forwarding)
- **Daily Analytics & Execution Logs**: กราฟสถิติแยกตามวันและรายโปรเจค ดูได้ทันทีว่าวันไหนกระตุ้นฐานข้อมูลตัวไหนบ้าง พร้อม Log ตรวจสอบ HTTP Status, Latency และ Response JSON
- **GitHub Actions & Supabase Edge Ready**: มาพร้อมไฟล์ `supabase/functions/auto-trigger-notify/index.ts`, `supabase/migrations/001_auto_trigger_setup.sql` และ `.github/workflows/supabase-auto-trigger.yml`

## การติดตั้งและใช้งาน (Local & Production)

```bash
npm install
cp .env.example .env
# ตั้งค่า CREDENTIAL_ENCRYPTION_KEY และ optional DEFAULT_SUPABASE_* ใน .env
npm run dev
```

Build สำหรับ Production:

```bash
npm run build
npm start
```

## การติดตั้งระบบบน GitHub (GitHub Deployment & Auto-Trigger)

1. สร้าง Repository ใหม่บน GitHub และ Push โค้ดขึ้นไป:
   ```bash
   git init
   git add .
   git commit -m "Initial SupaPulse Supabase Auto-Trigger system"
   git branch -M main
   git remote add origin https://github.com/<USERNAME>/<REPO>.git
   git push -u origin main
   ```
2. ไปที่ **Settings → Secrets and variables → Actions** บน GitHub แล้วเพิ่ม Secrets:
   - `SUPABASE_URL`: URL ของโปรเจค Supabase (เช่น `https://xxxx.supabase.co`)
   - `SUPABASE_ANON_KEY`: Supabase `anon` หรือ `service_role` key
   - `SUPABASE_EDGE_FUNCTION`: ชื่อ Edge Function (ค่าเริ่มต้น `auto-trigger-notify`)
   - `SUPAPULSE_WEBHOOK_URL` *(ไม่บังคับ)*: URL Webhook ของ SupaPulse (`https://<your-app>/api/webhooks/supabase/<project-id>`)
   - `SUPAPULSE_WEBHOOK_SECRET` *(ไม่บังคับ)*: Webhook Secret ของโปรเจคนั้นๆ
3. เปิดแท็บ **Actions** บน GitHub เพื่อรัน Workflow `Supabase Auto-Trigger & Keep-Alive` ได้ทันที หรือรอระบบทำงานอัตโนมัติทุก 6 ชั่วโมง
   - เวิร์กโฟลว์รันด้วย Bash/curl โดยตรง (ไม่ใช้ `actions/checkout@v4` จึงไม่เกิดคำเตือน `Node.js 20 is deprecated` บน Job `trigger-supabase`)
   - รองรับโหมด `auto` (ทดสอบ Edge Function ก่อน และสลับไปใช้ REST Keep-Alive `/rest/v1/` อัตโนมัติเมื่อยังไม่ได้ Deploy Edge Function)

## ระบบจัดการ Supabase Auto-Trigger & Logs บน GitHub Pages

เวิร์กโฟลว์ `.github/workflows/github-pages.yml` (รองรับ Node.js 24) จะ Build แดชบอร์ด **SupaPulse** (`dist/`) และเผยแพร่ขึ้น GitHub Pages โดยอัตโนมัติ:

1. ไปที่ **Settings → Pages** ใน GitHub Repository
2. เลือก **Source** เป็น **GitHub Actions**
3. เมื่อ Push โค้ดขึ้น Branch `main` ระบบจัดการ Supabase Auto-Trigger & Logs จะเปิดใช้งานได้ที่ `https://<USERNAME>.github.io/<REPO>/` โดยรองรับทั้งการเปิดแดชบอร์ดบนเบราว์เซอร์ทันที, การเชื่อมต่อ Supabase โดยตรง หรือเชื่อมต่อ Backend Server ภายนอก

## การติดตั้ง Supabase Edge Function & Postgres Trigger

```bash
supabase functions deploy auto-trigger-notify
```

จากนั้นนำ SQL ใน `supabase/migrations/001_auto_trigger_setup.sql` ไปรันใน **Supabase Dashboard → SQL Editor** เพื่อสร้างตาราง Heartbeat และ Trigger แจ้งเตือนแบบเรียลไทม์
