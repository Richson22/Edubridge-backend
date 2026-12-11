import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env.js";
import adminRouter from "./routes/admin.routes.js";
import adminChatRouter from "./routes/admin-chat.routes.js";
import authRouter from "./routes/auth.routes.js";
import chatRouter from "./routes/chat.routes.js";
import dashboardRouter from "./routes/dashboard.routes.js";
import healthRouter from "./routes/health.routes.js";
import paymentRouter from "./routes/payment.routes.js";
import paymentIssuesRouter from "./routes/payment-issues.routes.js";
import adminPaymentIssuesRouter from "./routes/admin-payment-issues.routes.js";

const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin: env.clientOrigins,
  credentials: true,
}));
app.use(express.json({
  limit: "1mb",
  verify: (request, _response, buffer) => {
    request.rawBody = Buffer.from(buffer);
  },
}));
app.use(cookieParser());

app.use("/api/health", healthRouter);
app.use("/api/admin/chat", adminChatRouter);
app.use("/api/admin", adminRouter);
app.use("/api/auth", authRouter);
app.use("/api/chat", chatRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/payments", paymentRouter);
app.use("/api/payment-issues", paymentIssuesRouter);
app.use("/api/admin/payment-issues", adminPaymentIssuesRouter);

app.use((_request, response) => {
  response.status(404).json({ error: "Route not found." });
});

app.use((error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error?.code === "LIMIT_FILE_SIZE") {
    response.status(413).json({ error: "Uploaded files must be 5 MB or smaller." });
    return;
  }

  if (error instanceof SyntaxError && "body" in error) {
    response.status(400).json({ error: "Request body must contain valid JSON." });
    return;
  }

  console.error("Unhandled API error:", error);
  response.status(500).json({ error: "Internal server error." });
});

export default app;
