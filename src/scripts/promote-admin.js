import mongoose from "mongoose";
import { env } from "../config/env.js";
import User from "../models/User.js";

const email = process.argv[2]?.trim().toLowerCase();
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("Usage: npm run admin:promote -- <registered-email>");
  process.exitCode = 1;
} else {
  try {
    await mongoose.connect(env.mongoUri);
    const user = await User.findOneAndUpdate(
      { email },
      { $set: { role: "admin" } },
      { new: true },
    );
    if (!user) {
      throw new Error("No account with that email exists. Register the account first.");
    }
    console.info("Admin role assigned.");
  } catch (error) {
    console.error("Could not promote the account:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
