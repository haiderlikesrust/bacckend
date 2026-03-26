import path from "node:path";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { loadEnv } from "./config/env.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { defaultUserLimiter } from "./middleware/rateLimit.js";
import { healthRouter } from "./routes/health.routes.js";
import { authRouter } from "./routes/auth.routes.js";
import { nutritionRouter } from "./routes/nutrition.routes.js";
import { feedRouter } from "./routes/feed.routes.js";
import { postsRouter } from "./routes/posts.routes.js";
import { usersRouter } from "./routes/users.routes.js";
import { usersPublicRouter } from "./routes/users-public.routes.js";
import { communitiesRouter } from "./routes/communities.routes.js";
import { pvpRouter } from "./routes/pvp.routes.js";
import { leaderboardRouter } from "./routes/leaderboard.routes.js";
import { notificationsRouter } from "./routes/notifications.routes.js";
import { badgesRouter } from "./routes/badges.routes.js";

export function createApp() {
  loadEnv();
  const app = express();
  const env = loadEnv();

  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGINS,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "2mb" }));

  const localUploadDir = env.LOCAL_UPLOAD_DIR?.trim();
  if (localUploadDir) {
    const abs = path.resolve(localUploadDir);
    app.use(
      "/v1/uploads",
      express.static(abs, {
        maxAge: env.NODE_ENV === "production" ? "7d" : 0,
        fallthrough: false,
      })
    );
  }

  app.use(healthRouter);

  const v1 = express.Router();
  v1.use("/auth", authRouter);
  v1.use(defaultUserLimiter);
  v1.use(badgesRouter);
  v1.use(usersRouter);
  v1.use(usersPublicRouter);
  v1.use(nutritionRouter);
  v1.use(feedRouter);
  v1.use(postsRouter);
  v1.use(communitiesRouter);
  v1.use(pvpRouter);
  v1.use(leaderboardRouter);
  v1.use(notificationsRouter);

  app.use("/v1", v1);

  app.use(errorHandler);
  return app;
}
