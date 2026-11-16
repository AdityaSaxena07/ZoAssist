import mongoose from "mongoose";

const uri = process.env["MONGODB_URI"];
const globalForMongoose = globalThis as typeof globalThis & {
  mongooseConnection?: Promise<typeof mongoose>;
};

export async function connectMongo(): Promise<typeof mongoose> {
  if (!uri) {
    if (process.env["NODE_ENV"] === "test" || process.env["VITEST"] === "true") {
      return mongoose;
    }
    throw new Error("MONGODB_URI is not configured.");
  }
  if (!globalForMongoose.mongooseConnection) {
    globalForMongoose.mongooseConnection = mongoose.connect(uri, {
      dbName: "zoassist",
    });
  }
  return globalForMongoose.mongooseConnection;
}

export function isMongoConfigured(): boolean {
  return Boolean(uri);
}
