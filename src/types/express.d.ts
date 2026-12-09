declare global {
  namespace Express {
    interface Request {
      // Set by AuthMiddleware.requireAuth.
      userId?: string;
    }
  }
}

export {};
