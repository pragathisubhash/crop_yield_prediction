/**
 * server.js – AgriPredict Express Backend
 */

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const { execFile } = require("child_process");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = parseInt(process.env.PORT) || 3000;
const SECRET = process.env.JWT_SECRET || "change_me_in_production";

// Uses "python" on Windows and "python3" on Render/Linux
const PYTHON =
  process.env.PYTHON_CMD ||
  (process.platform === "win32" ? "python" : "python3");

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname)));

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    message: { error: "Too many requests. Slow down." },
  })
);

// Demo login user
const DEMO_USER = {
  id: 1,
  username: process.env.ADMIN_USER || "admin",
  rawPass: process.env.ADMIN_PASS || "agri2024",
  role: "admin",
};

const passwordHashPromise = bcrypt.hash(DEMO_USER.rawPass, 10);

// Authentication middleware
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";

  if (!header.startsWith("Bearer ")) {
    return res.status(401).json({ error: "No token provided" });
  }

  try {
    req.user = jwt.verify(header.slice(7), SECRET);
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

// Health check
app.get("/health", (_req, res) => {
  res.json({
    status: "OK",
    service: "AgriPredict API",
    version: "1.0.0",
    timestamp: new Date().toISOString(),
  });
});

// Login
app.post("/api/login", async (req, res) => {
  const { username = "", password = "" } = req.body;

  if (!username || !password) {
    return res
      .status(400)
      .json({ error: "Username and password required" });
  }

  if (username !== DEMO_USER.username) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const hash = await passwordHashPromise;
  const validPassword = await bcrypt.compare(password, hash);

  if (!validPassword) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const token = jwt.sign(
    {
      id: DEMO_USER.id,
      username: DEMO_USER.username,
      role: DEMO_USER.role,
    },
    SECRET,
    { expiresIn: "8h" }
  );

  res.json({
    token,
    username: DEMO_USER.username,
    role: DEMO_USER.role,
    message: "Login successful",
  });
});

// Crop-yield prediction
app.post("/api/predict", requireAuth, (req, res) => {
  const {
    temperature,
    rainfall,
    humidity,
    soilType = "Loamy",
  } = req.body;

  for (const [key, value] of Object.entries({
    temperature,
    rainfall,
    humidity,
  })) {
    if (value === undefined || value === null || value === "") {
      return res.status(400).json({ error: `${key} is required` });
    }

    if (isNaN(Number(value))) {
      return res.status(400).json({ error: `${key} must be a number` });
    }
  }

  if (Number(temperature) < -10 || Number(temperature) > 60) {
    return res
      .status(400)
      .json({ error: "Temperature must be between -10 and 60 °C" });
  }

  if (Number(rainfall) < 0 || Number(rainfall) > 5000) {
    return res
      .status(400)
      .json({ error: "Rainfall must be between 0 and 5000 mm" });
  }

  if (Number(humidity) < 0 || Number(humidity) > 100) {
    return res
      .status(400)
      .json({ error: "Humidity must be between 0 and 100 %" });
  }

  execFile(
    PYTHON,
    [
      "predict.py",
      String(temperature),
      String(rainfall),
      String(humidity),
      String(soilType),
    ],
    { cwd: __dirname, timeout: 15000 },
    (err, stdout, stderr) => {
      if (err) {
        console.error("[predict] Python error:", stderr || err.message);

        return res.status(500).json({
          error: "Prediction engine error: " + (stderr || err.message),
        });
      }

      let parsed;

      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        return res.status(500).json({
          error: "Bad output from Python: " + stdout,
        });
      }

      if (parsed.error) {
        return res.status(500).json({ error: parsed.error });
      }

      res.json({
        yield: parsed.yield,
        unit: "tons/hectare",
        inputs: {
          temperature: Number(temperature),
          rainfall: Number(rainfall),
          humidity: Number(humidity),
          soilType,
        },
        timestamp: new Date().toISOString(),
      });
    }
  );
});

// Weather data
app.get("/api/weather", requireAuth, async (req, res) => {
  const city = (req.query.city || "Mumbai").trim();
  const apiKey = process.env.OPENWEATHER_API_KEY || "";

  // Uses demo weather data when no API key is configured
  if (
    !apiKey ||
    apiKey === "DEMO_KEY" ||
    apiKey === "your_openweather_api_key_here"
  ) {
    const mockBase = {
      Mumbai: 28,
      Delhi: 32,
      Bangalore: 26,
      Chennai: 31,
      Kolkata: 30,
      Hyderabad: 29,
      Jaipur: 33,
      Ahmedabad: 34,
    };

    const baseTemp = mockBase[city] || 25 + Math.random() * 10;

    return res.json({
      city,
      temperature: +(baseTemp + (Math.random() * 4 - 2)).toFixed(1),
      humidity: +(50 + Math.random() * 40).toFixed(0),
      description:
        ["Clear sky", "Partly cloudy", "Overcast", "Light rain"][
          Math.floor(Math.random() * 4)
        ] + " (demo)",
      rainfall: +(Math.random() * 15).toFixed(1),
      windSpeed: +(5 + Math.random() * 20).toFixed(1),
      icon: ["01d", "02d", "03d", "10d"][Math.floor(Math.random() * 4)],
      isMock: true,
    });
  }

  try {
    const { default: fetch } = await import("node-fetch").catch(() => ({
      default: globalThis.fetch,
    }));

    const url =
      `https://api.openweathermap.org/data/2.5/weather?q=` +
      `${encodeURIComponent(city)}&appid=${apiKey}&units=metric`;

    const response = await fetch(url);
    const data = await response.json();

    if (Number(data.cod) !== 200) {
      return res.status(400).json({ error: data.message });
    }

    res.json({
      city: data.name,
      temperature: data.main.temp,
      humidity: data.main.humidity,
      description: data.weather[0].description,
      rainfall: data.rain
        ? data.rain["1h"] || data.rain["3h"] || 0
        : 0,
      windSpeed: data.wind?.speed || 0,
      icon: data.weather[0].icon,
      isMock: false,
    });
  } catch (error) {
    res.status(500).json({
      error: "Weather service error: " + error.message,
    });
  }
});

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log("\nAgriPredict Server Running");
  console.log(`URL: http://localhost:${PORT}/login.html`);
  console.log(`Health: http://localhost:${PORT}/health`);
});