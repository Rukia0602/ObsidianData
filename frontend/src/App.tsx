import { useState, useEffect } from "react";
import { BrowserRouter as Router, Routes, Route, Outlet } from "react-router-dom";
import UploadPage from "@/pages/UploadPage";
import DashboardPage from "@/pages/DashboardPage";
import SignInPage from "@/pages/SignInPage";
import SignUpPage from "@/pages/SignUpPage";
import Navbar from "@/components/Navbar";
import IntroLoader from "@/components/IntroLoader";
import { STORAGE_KEYS } from "@/lib/brand";
import { ApiProvider } from "@/auth/ApiProvider";
import ProtectedRoute from "@/auth/ProtectedRoute";

function AuthenticatedShell({ showIntro, onIntroComplete }: {
  showIntro: boolean;
  onIntroComplete: () => void;
}) {
  return (
    <ApiProvider>
      {showIntro && <IntroLoader onComplete={onIntroComplete} />}
      <div className="no-print">
        <Navbar />
      </div>
      <Outlet />
    </ApiProvider>
  );
}

export default function App() {
  const [showIntro, setShowIntro] = useState(false);

  useEffect(() => {
    const seen =
      sessionStorage.getItem(STORAGE_KEYS.introSeen)
      ?? sessionStorage.getItem(STORAGE_KEYS.introSeenLegacy);
    if (!seen) {
      setShowIntro(true);
    }
  }, []);

  const handleIntroComplete = () => {
    sessionStorage.setItem(STORAGE_KEYS.introSeen, "1");
    sessionStorage.removeItem(STORAGE_KEYS.introSeenLegacy);
    setShowIntro(false);
  };

  return (
    <Router>
      <Routes>
        <Route path="/sign-in/*" element={<SignInPage />} />
        <Route path="/sign-up/*" element={<SignUpPage />} />
        <Route element={<ProtectedRoute />}>
          <Route element={(
            <AuthenticatedShell
              showIntro={showIntro}
              onIntroComplete={handleIntroComplete}
            />
          )}>
            <Route path="/" element={<UploadPage />} />
            <Route path="/dashboard" element={<DashboardPage />} />
          </Route>
        </Route>
      </Routes>
    </Router>
  );
}
