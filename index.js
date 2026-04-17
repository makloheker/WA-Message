const express = require("express");
const dotenv = require("dotenv");
const qrcode = require("qrcode");
const fs = require("fs"); // Tambahkan fs untuk mengelola folder
const { makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = require("@whiskeysockets/baileys");

dotenv.config();
const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;

// Middleware cek API Key
app.use((req, res, next) => {
	const key = req.headers["x-api-key"];
	if (key !== process.env.API_KEY) {
		return res.status(401).json({ status: false, message: "Unauthorized: Invalid API Key" });
	}
	next();
});

// Variabel global
let sock;
let qrCodeImage = null;
let isConnected = false;

// Inisialisasi WhatsApp
async function startWhatsApp() {
	const { state, saveCreds } = await useMultiFileAuthState("./auth");
	const { version } = await fetchLatestBaileysVersion();

	sock = makeWASocket({
		version,
		printQRInTerminal: false,
		auth: state,
		browser: ["Chrome (Linux)", "Chrome", "1.0.0"],
	});

	sock.ev.on("connection.update", async (update) => {
		const { connection, lastDisconnect, qr } = update;

		if (qr) {
			qrCodeImage = await qrcode.toDataURL(qr);
			isConnected = false;
			console.log("📱 Scan QR untuk login WhatsApp");
		}

		if (connection === "open") {
			console.log("✅ WhatsApp connected");
			isConnected = true;
			qrCodeImage = null; // Hapus cache QR karena sudah login
		} else if (connection === "close") {
			isConnected = false;
			const statusCode = lastDisconnect?.error?.output?.statusCode;

			// CEK APAKAH KELUAR DARI PERANGKAT (LOGGED OUT)
			if (statusCode === DisconnectReason.loggedOut) {
				console.log("❌ Device Logged Out! Menghapus folder auth dan membuat QR baru...");
				fs.rmSync("./auth", { recursive: true, force: true }); // Hapus sesi lama
				qrCodeImage = null;
				startWhatsApp(); // Mulai ulang untuk memunculkan QR baru
			} else {
				console.log("⚠️ WhatsApp disconnected, mencoba reconnect...");
				startWhatsApp(); // Auto reconnect jika cuma masalah sinyal
			}
		}
	});

	sock.ev.on("creds.update", saveCreds);
}

startWhatsApp();

// ✅ Endpoint 1: Cek status login
app.get("/status", async (req, res) => {
	if (isConnected) {
		return res.json({ status: true, message: "WhatsApp Aktif dan Siap Digunakan" });
	} else if (qrCodeImage) {
		return res.json({ status: false, message: "WhatsApp Tidak Aktif (Menunggu Scan QR)", qr: qrCodeImage });
	} else {
		return res.json({ status: false, message: "Sistem sedang menginisiasi atau memuat ulang sesi..." });
	}
});

// ✅ Endpoint 2: Kirim pesan / QR code
app.post("/send-message", async (req, res) => {
	if (!isConnected || !sock) {
		return res.status(400).json({ status: false, message: "WhatsApp not connected" });
	}

	const { number, message, type } = req.body;

	if (!number || !message) {
		return res.status(400).json({ status: false, message: "Number and message required" });
	}

	const isValid = /^(\+62|62|0)8[1-9][0-9]{7,10}$/.test(number);
	if (!isValid) return res.status(400).json({ status: false, message: "Nomor tidak valid" });

	let phoneNumber = number.replace(/[^0-9]/g, "");
	if (phoneNumber.startsWith("0")) phoneNumber = "62" + phoneNumber.slice(1);
	const jid = phoneNumber + "@s.whatsapp.net";

	try {
		if (type === "kode") {
			const buffer = await qrcode.toBuffer(message);
			await sock.sendMessage(jid, { image: buffer, caption: `Kode Anda: ${message}` });
			return res.json({ status: true, message: "QR code sent successfully" });
		} else {
			await sock.sendMessage(jid, { text: message });
			return res.json({ status: true, message: "Message sent successfully" });
		}
	} catch (err) {
		console.error("Send error:", err);
		res.status(500).json({ status: false, message: "Failed to send message", error: err.message });
	}
});

// ✅ Endpoint 3: Force Reset Auth (Dari Dashboard Admin)
app.post("/reset-auth", async (req, res) => {
	console.log("⚠️ Menerima perintah FORCE RESET dari Dashboard...");

	// Matikan koneksi socket yang sedang berjalan (jika ada)
	if (sock) {
		sock.ev.removeAllListeners();
		try {
			sock.end(new Error("Force Reset by Admin"));
		} catch (e) {}
	}

	isConnected = false;
	qrCodeImage = null;
	sock = null;

	// Hapus folder auth secara paksa
	try {
		if (fs.existsSync("./auth")) {
			fs.rmSync("./auth", { recursive: true, force: true });
			console.log("✅ Folder auth berhasil dihapus paksa.");
		}
	} catch (err) {
		console.error("❌ Gagal menghapus folder auth:", err);
		return res.status(500).json({ status: false, message: "Gagal menghapus folder auth" });
	}

	// Mulai ulang WhatsApp untuk generate QR baru
	startWhatsApp();
	return res.json({ status: true, message: "Sesi WhatsApp berhasil di-reset. Sedang memuat QR Code baru..." });
});

app.get("/", (req, res) => res.json({ status: true, message: "Baileys WhatsApp API is running" }));
app.listen(PORT, "0.0.0.0", () => console.log(`🚀 Server berjalan di port ${PORT}`));
