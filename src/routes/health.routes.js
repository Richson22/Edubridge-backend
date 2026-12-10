import { Router } from "express";
import { getDatabaseStatus } from "../config/database.js";

const router = Router();

router.get("/", (_request, response) => {
  const database = getDatabaseStatus();
  const isReady = database === "connected";

  response.status(isReady ? 200 : 503).json({
    status: isReady ? "ok" : "unavailable",
    service: "edubridge-api",
    database,
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

export default router;
