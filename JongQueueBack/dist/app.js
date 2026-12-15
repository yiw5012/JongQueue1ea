import "dotenv/config";
import express from "express";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
const serviceAccountPath = join(dirname(fileURLToPath(import.meta.url)), "config", "firebase-adminsdk-fbsvc-cdfa15f3d7.json");
const serviceAccount = JSON.parse(readFileSync(serviceAccountPath, "utf8"));
if (!getApps().length) {
    initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
}
const db = getFirestore();
const normalizeVehicle = (doc, index) => {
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
app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.header("Access-Control-Allow-Methods", "GET,POST,PATCH,OPTIONS");
    if (req.method === "OPTIONS")
        return res.sendStatus(204);
    next();
});
const verifyLineToken = async (idToken) => {
    const channelId = process.env.LINE_CHANNEL_ID;
    if (!channelId)
        throw new Error("LINE_CHANNEL_ID is not configured");
    const response = await fetch("https://api.line.me/oauth2/v2.1/verify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
    });
    if (!response.ok)
        throw new Error("Invalid LINE ID token");
    return await response.json();
};
const findUserByLineId = async (lineUserId) => {
    const snapshot = await db.collection("users").where("lineUserId", "==", lineUserId).limit(1).get();
    if (snapshot.empty)
        return null;
    const doc = snapshot.docs[0];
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
const requireLineAuth = async (req, res, next) => {
    try {
        const authorization = req.header("authorization") ?? "";
        const idToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
        if (!idToken)
            return res.status(401).json({ error: "กรุณาเข้าสู่ระบบด้วย LINE" });
        const verified = await verifyLineToken(idToken);
        const user = await findUserByLineId(verified.sub);
        if (!user || !user.active)
            return res.status(403).json({ error: "ไม่มีสิทธิ์เข้าถึงระบบ" });
        res.locals.lineUser = user;
        next();
    }
    catch (error) {
        res.status(401).json({ error: "LINE ID Token ไม่ถูกต้อง" });
    }
};
const requireAdmin = (req, res, next) => {
    const user = res.locals.lineUser;
    if (user?.role !== "admin")
        return res.status(403).json({ error: "เฉพาะผู้ดูแลระบบเท่านั้น" });
    next();
};
app.post("/api/auth/me", async (req, res, next) => {
    try {
        const idToken = req.body.idToken;
        if (!idToken)
            return res.status(400).json({ error: "ไม่พบ LINE ID Token" });
        const verified = await verifyLineToken(idToken);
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
    }
    catch (error) {
        next(error);
    }
});
app.get("/api/health", (_req, res) => {
    res.json({ ok: true, projectId: serviceAccount.project_id });
});
app.get("/api/users", requireLineAuth, requireAdmin, async (_req, res, next) => {
    try {
        const snapshot = await db.collection("users").get();
        res.json(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), active: doc.data().active !== false })).filter(user => user.active));
    }
    catch (error) {
        next(error);
    }
});
app.get("/api/notifications", async (_req, res, next) => {
    try {
        const snapshot = await db.collection("notifications").orderBy("createdAt", "desc").limit(20).get();
        res.json(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data(), createdAt: doc.data().createdAt?.toDate?.().toISOString?.() ?? null })));
    }
    catch (error) {
        next(error);
    }
});
app.get("/api/vehicles", async (_req, res, next) => {
    try {
        const snapshot = await db.collection("vehicles").get();
        if (snapshot.empty)
            return res.json([]);
        res.json(snapshot.docs.map((doc, index) => normalizeVehicle(doc, index)).filter(vehicle => vehicle.active && vehicle.plate !== "" && vehicle.plate !== "-"));
    }
    catch (error) {
        next(error);
    }
});
app.get("/api/drivers", async (_req, res, next) => {
    try {
        const snapshot = await db.collection("drivers").get();
        if (snapshot.empty)
            return res.json([]);
        res.json(snapshot.docs.map(doc => {
            const data = doc.data();
            return { id: doc.id, name: data.name ?? data.fullName ?? "", phone: data.phone ?? data.phoneNumber ?? "", lineUserId: data.lineUserId ?? "", active: data.active !== false };
        }).filter(driver => driver.active));
    }
    catch (error) {
        next(error);
    }
});
app.get("/api/bookings", async (_req, res, next) => {
    try {
        const snapshot = await db.collection("bookings").orderBy("date").get();
        const thaiStatus = { pending: "รออนุมัติ", approved: "อนุมัติแล้ว", assigned: "อนุมัติแล้ว", completed: "อนุมัติแล้ว", can: "ปฏิเสธ", cancelled: "ปฏิเสธ", รออนุมัติ: "รออนุมัติ", อนุมัติแล้ว: "อนุมัติแล้ว", ปฏิเสธ: "ปฏิเสธ" };
        res.json(snapshot.docs.map((doc, index) => {
            const data = doc.data();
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
                status: thaiStatus[String(data.status)] ?? "รออนุมัติ",
                vehicleId: data.vehicleId ?? "",
                vehiclePlateNumber: data.vehiclePlateNumber ?? "",
                driverId: data.driverId ? Number(data.driverId) : undefined,
                driverName: data.driverName,
            };
        }));
    }
    catch (error) {
        next(error);
    }
});
app.post("/api/bookings", requireLineAuth, async (req, res, next) => {
    try {
        const body = req.body;
        if (!body.date || !body.start || !body.end || !body.vehicleId || !body.purpose || !body.destination) {
            return res.status(400).json({ error: "กรุณากรอกข้อมูลจองให้ครบถ้วน" });
        }
        if (body.end <= body.start)
            return res.status(400).json({ error: "เวลาสิ้นสุดต้องมากกว่าเวลาเริ่มต้น" });
        const existing = await db.collection("bookings").get();
        const conflict = existing.docs.some(doc => {
            const item = doc.data();
            const date = item.date ?? "";
            const start = item.startTime ?? item.start;
            const end = item.endTime ?? item.end;
            const sameVehicle = String(item.vehicleId) === String(body.vehicleId);
            return sameVehicle && date === body.date && !["can", "cancelled", "ปฏิเสธ"].includes(item.status) && body.start < end && body.end > start;
        });
        if (conflict)
            return res.status(409).json({ error: "ช่วงเวลานี้รถคันนี้ถูกจองแล้ว" });
        const lineUser = res.locals.lineUser;
        const vehicleSnapshot = await db.collection("vehicles").doc(String(body.vehicleId)).get();
        const vehicleData = vehicleSnapshot.data();
        const id = String(Date.now());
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
            status: "รออนุมัติ",
        });
    }
    catch (error) {
        next(error);
    }
});
app.patch("/api/bookings/:id/approve", requireLineAuth, requireAdmin, async (req, res, next) => {
    try {
        const { driverId } = req.body;
        const lineUser = res.locals.lineUser;
        if (!driverId)
            return res.status(400).json({ error: "กรุณาเลือกคนขับ" });
        const bookingRef = db.collection("bookings").doc(req.params.id);
        const [bookingSnapshot, driverSnapshot] = await Promise.all([bookingRef.get(), db.collection("drivers").doc(String(driverId)).get()]);
        if (!bookingSnapshot.exists)
            return res.status(404).json({ error: "ไม่พบรายการจอง" });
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
    }
    catch (error) {
        next(error);
    }
});
app.patch("/api/bookings/:id/reject", requireLineAuth, requireAdmin, async (req, res, next) => {
    try {
        const bookingRef = db.collection("bookings").doc(req.params.id);
        const snapshot = await bookingRef.get();
        if (!snapshot.exists)
            return res.status(404).json({ error: "ไม่พบรายการจอง" });
        const booking = snapshot.data();
        const now = FieldValue.serverTimestamp();
        await bookingRef.set({ status: "can", updatedAt: now }, { merge: true });
        await db.collection("booking_history").doc().set({
            bookingId: req.params.id,
            action: "cancelled",
            oldStatus: booking?.status ?? "pending",
            newStatus: "can",
            actorId: res.locals.lineUser.id,
            detail: "ปฏิเสธคำขอจอง",
            vehicleId: booking?.vehicleId ?? null,
            driverId: null,
            createdAt: now,
        });
        res.json({ ok: true, status: "can" });
    }
    catch (error) {
        next(error);
    }
});
app.use((error, _req, res, _next) => {
    console.error(error);
    res.status(500).json({ error: "ไม่สามารถเชื่อมต่อ Firebase ได้" });
});
//# sourceMappingURL=app.js.map