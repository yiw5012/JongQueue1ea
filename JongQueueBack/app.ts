import dotenv from "dotenv";
dotenv.config();
import express from "express";

// แสดงค่า Environment Variables ที่โหลดได้ (สำหรับ debug)
console.log("[Server] Environment variables loaded:");
console.log("[Server]   PORT:", process.env.PORT);
console.log("[Server]   ALLOWED_ORIGIN:", process.env.ALLOWED_ORIGIN);
console.log("[Server]   LINE_CHANNEL_ID:", process.env.LINE_CHANNEL_ID ? "***" + process.env.LINE_CHANNEL_ID.slice(-4) : "NOT SET");
console.log("[Server]   FIREBASE_PROJECT_ID:", process.env.FIREBASE_PROJECT_ID);
console.log("[Server]   NODE_ENV:", process.env.NODE_ENV);
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import rateLimit from "express-rate-limit";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import type { FirebaseFirestoreError } from "firebase-admin/firestore";

let serviceAccount: any;
let db: FirebaseFirestore.Firestore;

try {
  const serviceAccountPath = join(dirname(fileURLToPath(import.meta.url)), "config", "firebase-adminsdk-fbsvc-cdfa15f3d7.json");
  serviceAccount = JSON.parse(readFileSync(serviceAccountPath, "utf8"));

  if (!getApps().length) {
    initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  }

  db = getFirestore();
} catch (error: any) {
  console.error("Firebase initialization failed:", error.message);
  process.exit(1);
}

const normalizeVehicle = (doc: FirebaseFirestore.QueryDocumentSnapshot, index: number) => {
  const data = doc.data();
  const plate = data.plateNumber ?? data.plate ?? "-";
  const name = data.name || [data.brand, data.model].filter(Boolean).join(" ") || "รถไม่ระบุชื่อ";
  return {
    id: doc.id,
    name,
    plate,
    type: data.type ?? data.category ?? data.model ?? "รถบริการ",
    seats: Number(data.capacity ?? data.seats ?? data.capacticy ?? 1),
    color: data.color ?? "#1f6f78",
    active: data.active !== false,
  };
};

export const app = express();
app.use(express.json());

// Rate limiting: จำกัด 1000 คำขอต่อ IP ต่อ 15 นาที (สำหรับ development)
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  message: { error: "ส่งคำขอมากเกินไป กรุณาลองใหม่ภายหลัง" },
  standardHeaders: true,
  legacyHeaders: false,
});
// ยกเว้น endpoint ตรวจสอบสภาพระบบจาก rate limit
app.get("/api/health", (_req, res) => {
  res.json({ ok: true, projectId: serviceAccount.project_id });
});
app.use(limiter);



// CORS: อนุญาตโดเมนที่กำหนดใน environment variable หรือโดเมน trycloudflare แบบไดนามิก
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "http://localhost:4200";
app.use((req, res, next) => {
  const origin = req.header("Origin") || "";
  // อนุญาต trycloudflare, devtunnels และ localhost (สำหรับ development เปลี่ยน URL บ่อย)
  const isTryCloudflare = origin.endsWith(".trycloudflare.com");
  const isDevTunnels = origin.endsWith(".devtunnels.ms");
  const isLocalhost = origin.startsWith("http://localhost:") || origin.includes("0.0.0.0");
  const allowedOrigin = isTryCloudflare || isDevTunnels || isLocalhost ? origin : ALLOWED_ORIGIN;

  res.header("Access-Control-Allow-Origin", allowedOrigin);
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.header("Access-Control-Allow-Methods", "GET,POST,PATCH,OPTIONS");
  res.header("Access-Control-Allow-Credentials", "true");
  res.header("X-Content-Type-Options", "nosniff");
  res.header("X-Frame-Options", "DENY");
  res.header("Referrer-Policy", "strict-origin-when-cross-origin");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

type AuthenticatedUser = {
  id: string;
  displayName: string;
  lineUserId: string;
  role: "user" | "admin" | "driver";
  phone: string;
};

// สถานะภาษาไทยสำหรับใช้ร่วมกันในทุก route (ย้ายออกมาระดับ module)
const thaiStatus: Record<string, string> = {
  pending: "รออนุมัติ",
  approved: "อนุมัติแล้ว",
  assigned: "อนุมัติแล้ว",
  completed: "อนุมัติแล้ว",
  can: "ปฏิเสธ",
  cancelled: "ปฏิเสธ",
  vacant: "ว่าง",
  full: "เต็ม",
};


const verifyLineToken = async (idToken: string) => {
  const channelId = process.env.LINE_CHANNEL_ID;
  console.log("[LINE Auth] Channel ID configured:", channelId ? "yes (length: " + channelId.length + ")" : "no");
  if (!channelId) throw new Error("LINE_CHANNEL_ID is not configured in .env");
  const response = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  const responseText = await response.text();
  console.log("[LINE Auth] Verify response status:", response.status);
  if (!response.ok) {
    console.log("[LINE Auth] Verify response body:", responseText);
    throw new Error("Invalid LINE ID token (status: " + response.status + ")");
  }
  return JSON.parse(responseText) as { sub: string; name?: string; picture?: string };
};

const findUserByLineId = async (lineUserId: string) => {
  const snapshot = await db.collection("users").where("lineUserId", "==", lineUserId).limit(1).get();
  if (snapshot.empty) return null;
  const doc = snapshot.docs[0]!;
  const data = doc.data();
  return {
    id: doc.id,
    displayName: data.displayName ?? data.name ?? "",
    lineUserId,
    role: data.role === "admin" || data.role === "driver" ? data.role : "user",
    phone: data.phone ?? "",
    active: data.active !== false,
  };
};

const requireLineAuth = async (req: express.Request, res: express.Response, next: express.NextFunction) => {
  try {
    const authorization = req.header("authorization") ?? "";
    const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!idToken) return res.status(401).json({ error: "กรุณาเข้าสู่ระบบด้วย LINE" });
    const verified = await verifyLineToken(idToken);
    const user = await findUserByLineId(verified.sub);
    if (!user || !user.active) return res.status(403).json({ error: "ไม่มีสิทธิ์เข้าถึงระบบ" });
    res.locals.lineUser = user;
    next();
  } catch (error) {
    res.status(401).json({ error: "LINE ID Token ไม่ถูกต้อง" });
  }
};

const requireAdmin = (req: express.Request, res: express.Response, next: express.NextFunction) => {
  const user = res.locals.lineUser as AuthenticatedUser | undefined;
  if (user?.role !== "admin") return res.status(403).json({ error: "เฉพาะผู้ดูแลระบบเท่านั้น" });
  next();
};

// API สำหรับดึงคำขอรออนุมัติ (สำหรับแอดมิน)
app.get("/api/requests", requireLineAuth, requireAdmin, async (req, res, next) => {
  try {
    const pendingStatuses = ["pending", "รออนุมัติ"];
    const snapshot = await db.collection("bookings")
      .where("status", "in", pendingStatuses)
      .get();
    const requests = snapshot.docs.map((doc) => {
      const data = doc.data();
      const rawStatus = String(data.status ?? "pending");
      return {
        id: data.bookingId ?? doc.id,
        requesterId: data.requesterId ?? "",
        requester: data.requesterName ?? data.requester ?? "",
        requesterLineUserId: data.requesterLineUserId ?? "",
        date: data.date ?? "",
        start: data.startTime ?? data.start ?? "",
        end: data.endTime ?? data.end ?? "",
        destination: data.destination ?? "",
        purpose: data.purpose ?? "",
        phone: data.phone ?? "",
        passengers: Number(data.passengers ?? 1),
        status: rawStatus,
        statusThai: thaiStatus[rawStatus] ?? "รออนุมัติ",
        vehicleId: data.vehicleId ?? "",
        vehiclePlateNumber: data.vehiclePlateNumber ?? "",
        driverId: data.driverId ? String(data.driverId) : undefined,
        driverName: data.driverName,
      };
    });
    res.json({ requests });
  } catch (error) { next(error); }
});


// --- LINE Authentication Endpoint ---
app.post("/api/auth/me", async (req, res, next) => {
  try {
    const idToken = req.body.idToken;
    console.log("[LINE Auth] /api/auth/me called, idToken present:", !!idToken);
    
    if (!idToken) {
      return res.status(400).json({ error: "ไม่พบ LINE ID Token" });
    }
    
    const verified = await verifyLineToken(idToken);
    console.log("[LINE Auth] Token verified, sub:", verified.sub);
    
    let user = await findUserByLineId(verified.sub);
    
    if (!user) {
      const doc = await db.collection("users").add({
        lineUserId: verified.sub,
        displayName: verified.name ?? "",
        phone: "",
        role: "user",
        active: true,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      user = { id: doc.id, displayName: verified.name ?? "", lineUserId: verified.sub, role: "user", phone: "", active: true };
    }
    
    res.json(user);
  } catch (error) {
    console.log("[LINE Auth] Authentication error:", error instanceof Error ? error.message : error);
    res.status(401).json({ error: "Authentication failed" });
  }
});



app.get("/api/users", requireLineAuth, requireAdmin, async (_req, res, next) => {
  try {
    const snapshot = await db.collection("users").get();
    res.json(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), active: doc.data().active !== false })).filter(user => user.active));
  } catch (error) { next(error); }
});

app.get("/api/notifications", requireLineAuth, async (_req, res, next) => {
  try {
    const snapshot = await db.collection("notifications").orderBy("createdAt", "desc").limit(20).get();
    res.json(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: doc.data().createdAt?.toDate?.().toISOString?.() ?? null })));
  } catch (error) { next(error); }
});

app.get("/api/vehicles", async (_req, res, next) => {
  try {
    const snapshot = await db.collection("vehicles").get();
    if (snapshot.empty) return res.json([]);
    res.json(snapshot.docs.map((doc, index) => normalizeVehicle(doc, index)).filter(vehicle => vehicle.active && vehicle.plate !== "" && vehicle.plate !== "-"));
  } catch (error) { next(error); }
});

app.get("/api/drivers", requireLineAuth, async (_req, res, next) => {
  try {
    const snapshot = await db.collection("drivers").get();
    if (snapshot.empty) return res.json([]);
    res.json(snapshot.docs.map(doc => {
      const data = doc.data();
      return { id: doc.id, name: data.name ?? data.fullName ?? "", phone: data.phone ?? data.phoneNumber ?? "", lineUserId: data.lineUserId ?? "", active: data.active !== false };
    }).filter(driver => driver.active));
  } catch (error) { next(error); }
});

app.get("/api/bookings", requireLineAuth, async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 50));
    const offset = (page - 1) * limit;

    const snapshot = await db.collection("bookings").orderBy("date").get();
    const allDocs = snapshot.docs;

    const paginatedDocs = allDocs.slice(offset, offset + limit);

    res.json({
      bookings: paginatedDocs.map((doc) => {
        const data = doc.data();
        const rawStatus = String(data.status ?? "pending");
        return {
          id: data.bookingId ?? doc.id,
          requesterId: data.requesterId ?? "",
          requester: data.requesterName ?? data.requester ?? "",
          requesterLineUserId: data.requesterLineUserId ?? "",
          date: data.date ?? "",
          start: data.startTime ?? data.start ?? "",
          end: data.endTime ?? data.end ?? "",
          destination: data.destination ?? "",
          purpose: data.purpose ?? "",
          phone: data.phone ?? "",
          passengers: Number(data.passengers ?? 1),
          status: rawStatus,
          statusThai: thaiStatus[rawStatus] ?? "รออนุมัติ",
          vehicleId: data.vehicleId ?? "",
          vehiclePlateNumber: data.vehiclePlateNumber ?? "",
          driverId: data.driverId ? String(data.driverId) : undefined,
          driverName: data.driverName,
        };
      }),
      pagination: {
        page,
        limit,
        total: allDocs.length,
        totalPages: Math.ceil(allDocs.length / limit),
        hasNext: offset + limit < allDocs.length,
        hasPrev: page > 1,
      },
    });
  } catch (error) { next(error); }
});

app.post("/api/bookings", requireLineAuth, async (req, res, next) => {
  try {
    const body = req.body;
    if (!body.date || !body.start || !body.end || !body.vehicleId || !body.purpose || !body.destination) {
      return res.status(400).json({ error: "กรุณากรอกข้อมูลจองให้ครบถ้วน" });
    }
    if (body.end <= body.start) return res.status(400).json({ error: "เวลาสิ้นสุดต้องมากกว่าเวลาเริ่มต้น" });

    // ตรวจสอบว่าไม่ใช่วันที่ย้อนหลัง
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const bookingDate = new Date(body.date + "T00:00:00");
    if (bookingDate < today) {
      return res.status(400).json({ error: "ไม่สามารถจองรถในวันที่ย้อนหลังได้" });
    }

    const existing = await db.collection("bookings")
      .where("date", "==", body.date)
      .where("vehicleId", "==", String(body.vehicleId))
      .get();
    const conflict = existing.docs.some(doc => {
      const item = doc.data();
      const start = item.startTime ?? item.start;
      const end = item.endTime ?? item.end;
      return !["can", "cancelled", "ปฏิเสธ", "rejected"].includes(item.status) && body.start < end && body.end > start;
    });
    if (conflict) return res.status(409).json({ error: "ช่วงเวลานี้รถคันนี้ถูกจองแล้ว" });

    const lineUser = res.locals.lineUser as AuthenticatedUser;
    const vehicleSnapshot = await db.collection("vehicles").doc(String(body.vehicleId)).get();
    const vehicleData = vehicleSnapshot.data();
    const id = randomUUID();
    const booking = {
      bookingId: id,
      requesterId: lineUser.id,
      requesterLineUserId: lineUser.lineUserId,
      requesterName: lineUser.displayName,
      date: body.date,
      startTime: body.start,
      endTime: body.end,
      destination: body.destination,
      purpose: body.purpose,
      phone: body.phone || "",
      status: "pending",
      vehicleId: String(body.vehicleId),
      vehiclePlateNumber: vehicleData?.plateNumber ?? vehicleData?.plate ?? "",
      driverId: null,
      driverName: null,
      assignedBy: null,
      assignedAt: null,
      passengers: Number(body.passengers || 1),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await db.collection("bookings").doc(id).set(booking);
    await db.collection("booking_history").doc().set({
      bookingId: id,
      action: "created",
      oldStatus: null,
      newStatus: "pending",
      actorId: booking.requesterId,
      detail: "ส่งคำขอจองรถ",
      vehicleId: booking.vehicleId,
      driverId: null,
      createdAt: FieldValue.serverTimestamp(),
    });
    await db.collection("notifications").doc().set({
      bookingId: id,
      targetType: "user",
      targetUserId: booking.requesterId,
      lineUserId: booking.requesterLineUserId,
      event: "booking_created",
      status: "pending",
      payload: booking,
      scheduledAt: null,
      sentAt: null,
      retryCount: 0,
      error: null,
      createdAt: FieldValue.serverTimestamp(),
    });
    res.status(201).json({
      id,
      requester: booking.requesterName,
      date: booking.date,
      start: booking.startTime,
      end: booking.endTime,
      destination: booking.destination,
      purpose: booking.purpose,
      passengers: booking.passengers,
      vehicleId: booking.vehicleId,
      status: "pending",
      statusThai: "รออนุมัติ",
    });
  } catch (error) { next(error); }
});

app.patch("/api/bookings/:id/approve", requireLineAuth, requireAdmin, async (req, res, next) => {
  try {
    const { driverId } = req.body;
    const lineUser = res.locals.lineUser as AuthenticatedUser;
    if (!driverId) return res.status(400).json({ error: "กรุณาเลือกคนขับ" });

    const bookingRef = db.collection("bookings").doc(req.params.id);
    const [bookingSnapshot, driverSnapshot] = await Promise.all([bookingRef.get(), db.collection("drivers").doc(String(driverId)).get()]);
    if (!bookingSnapshot.exists) return res.status(404).json({ error: "ไม่พบรายการจอง" });
    const booking = bookingSnapshot.data();
    const driver = driverSnapshot.data();
    const now = FieldValue.serverTimestamp();

    await bookingRef.set({
      status: "assigned",
      driverId: String(driverId),
      driverName: driver?.name ?? "",
      assignedBy: lineUser.id,
      assignedAt: now,
      updatedAt: now,
    }, { merge: true });

    await db.collection("booking_history").doc().set({
      bookingId: req.params.id,
      action: "assigned",
      oldStatus: booking?.status ?? "pending",
      newStatus: "assigned",
      actorId: lineUser.id,
      detail: `มอบหมายคนขับ ${driver?.name ?? ""}`,
      vehicleId: booking?.vehicleId ?? null,
      driverId: String(driverId),
      createdAt: now,
    });

    await Promise.all([
      db.collection("notifications").doc().set({
        bookingId: req.params.id,
        targetType: "driver",
        targetUserId: String(driverId),
        lineUserId: driver?.lineUserId ?? "",
        event: "booking_assigned",
        status: "pending",
        payload: { destination: booking?.destination, date: booking?.date, startTime: booking?.startTime, endTime: booking?.endTime },
        scheduledAt: null,
        sentAt: null,
        retryCount: 0,
        error: null,
        createdAt: now,
      }),
      db.collection("notifications").doc().set({
        bookingId: req.params.id,
        targetType: "user",
        targetUserId: booking?.requesterId ?? "",
        lineUserId: booking?.requesterLineUserId ?? "",
        event: "booking_approved",
        status: "pending",
        payload: { vehiclePlateNumber: booking?.vehiclePlateNumber, driverName: driver?.name ?? "" },
        scheduledAt: null,
        sentAt: null,
        retryCount: 0,
        error: null,
        createdAt: now,
      }),
    ]);
    res.json({ ok: true, status: "assigned", driverId: String(driverId), driverName: driver?.name ?? "" });
  } catch (error) { next(error); }
});

app.patch("/api/bookings/:id/reject", requireLineAuth, requireAdmin, async (req, res, next) => {
  try {
    const bookingRef = db.collection("bookings").doc(req.params.id);
    const snapshot = await bookingRef.get();
    if (!snapshot.exists) return res.status(404).json({ error: "ไม่พบรายการจอง" });
    const booking = snapshot.data();
    const now = FieldValue.serverTimestamp();
    await bookingRef.set({ status: "can", updatedAt: now }, { merge: true });
    await db.collection("booking_history").doc().set({
      bookingId: req.params.id,
      action: "cancelled",
      oldStatus: booking?.status ?? "pending",
      newStatus: "can",
      actorId: (res.locals.lineUser as AuthenticatedUser).id,
      detail: "ปฏิเสธคำขอจอง",
      vehicleId: booking?.vehicleId ?? null,
      driverId: null,
      createdAt: now,
    });
    await db.collection("notifications").doc().set({
      bookingId: req.params.id,
      targetType: "user",
      targetUserId: booking?.requesterId ?? "",
      lineUserId: booking?.requesterLineUserId ?? "",
      event: "booking_rejected",
      status: "pending",
      payload: { destination: booking?.destination, date: booking?.date, startTime: booking?.startTime, endTime: booking?.endTime },
      scheduledAt: null,
      sentAt: null,
      retryCount: 0,
      error: null,
      createdAt: now,
    });
    res.json({ ok: true, status: "can" });
  } catch (error) { next(error); }
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Server Error:", error);
  const isDev = process.env.NODE_ENV !== "production";
  res.status(500).json({
    error: isDev && error instanceof Error ? error.message : "เกิดข้อผิดพลาดในระบบ",
    ...(isDev && error instanceof Error && { stack: error.stack }),
  });
});