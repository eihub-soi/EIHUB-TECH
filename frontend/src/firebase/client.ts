import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore } from "firebase/firestore";

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const isPreviewEnv =
  import.meta.env.VITE_VERCEL_ENV === "preview" ||
  import.meta.env.VITE_ENVIRONMENT === "preview";
const isProdFirebaseProject = firebaseConfig.projectId === "ei-hub-9a4a2";

// Check if Firebase config is fully provided and isolated from production in Preview
export const isFirebaseConfigured = !!(
  firebaseConfig.apiKey &&
  firebaseConfig.projectId &&
  firebaseConfig.authDomain &&
  !(isPreviewEnv && isProdFirebaseProject)
);

// Initialize Firebase App
const app =
  getApps().length === 0 && isFirebaseConfigured
    ? initializeApp(firebaseConfig)
    : getApps().length > 0
      ? getApp()
      : null;

export const auth = app ? getAuth(app) : null;
export const db = app ? getFirestore(app) : null;
