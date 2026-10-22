import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';

type PortalRole = 'donor' | 'ngo' | 'admin';
type AuthMode = 'login' | 'signup';

export default function AuthPortal() {
  const [currentRole, setCurrentRole] = useState<PortalRole | null>(null);
  const [currentMode, setCurrentMode] = useState<AuthMode>('login');
  
  // Form Fields State
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [regNumber, setRegNumber] = useState(''); // For NGOs

  const handleOpenPortal = (role: PortalRole) => {
    setCurrentRole(role);
    setCurrentMode('login');
    setEmail('');
    setPassword('');
    setFullName('');
    setPhone('');
    setAddress('');
    setRegNumber('');
  };

  const handleGoHome = () => {
    setCurrentRole(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    alert(`Success! ${currentMode.toUpperCase()} completed for ${currentRole?.toUpperCase()} (${email})`);
  };

  const handleGoogleAuth = () => {
    alert(`Redirecting to Google Secure Authentication for ${currentRole?.toUpperCase()}...`);
  };

  return (
    <div className="bg-gradient-to-br from-slate-900 via-teal-950 to-emerald-950 min-h-screen flex flex-col justify-between font-sans text-gray-100">
      
      {/* Header */}
      <header className="w-full py-5 px-8 bg-slate-900/80 backdrop-blur-md border-b border-slate-800 flex justify-between items-center shadow-md">
        <div className="flex items-center space-x-3 cursor-pointer" onClick={handleGoHome}>
          <div className="bg-emerald-500 text-slate-950 p-2.5 rounded-xl font-bold text-xl shadow-lg shadow-emerald-500/30">🌐</div>
          <div>
            <span className="text-xl font-extrabold text-white tracking-wide">AI-Bridge Network</span>
            <span className="block text-xs text-emerald-400 font-medium">Smart Donation & Auto-Cataloging Hub</span>
          </div>
        </div>
        {currentRole && (
          <button 
            onClick={handleGoHome} 
            className="text-sm font-semibold text-emerald-400 hover:text-emerald-300 transition bg-slate-800/60 px-4 py-2 rounded-xl border border-slate-700"
          >
            ← Back to Portals
          </button>
        )}
      </header>

      {/* Main Container */}
      <main className="flex-grow flex items-center justify-center p-6">
        
        {!currentRole ? (
          /* VIEW 1: LANDING PAGE (3 PORTAL CARDS) */
          <div className="w-full max-w-6xl">
            <div className="text-center mb-14">
              <span className="bg-emerald-500/10 text-emerald-400 text-xs font-semibold px-3 py-1.5 rounded-full border border-emerald-500/20 uppercase tracking-widest">Infosys Springboard 7.0 Project</span>
              <h1 className="text-4xl md:text-5xl font-black text-white mt-4 mb-4 tracking-tight">AI-Bridge Portal Ecosystem</h1>
              <p className="text-slate-400 text-base md:text-lg max-w-2xl mx-auto">Select your specialized portal to access AI item scanning, multi-tenant database records, and direct distribution tracking.</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              
              {/* 1. Donor Portal */}
              <div 
                onClick={() => handleOpenPortal('donor')} 
                className="bg-slate-900/90 backdrop-blur-md rounded-3xl p-8 shadow-2xl hover:shadow-emerald-500/10 transition duration-300 transform hover:-translate-y-2 cursor-pointer border border-slate-800 hover:border-emerald-500/50 flex flex-col items-center text-center group"
              >
                <div className="w-18 h-18 w-16 h-16 bg-emerald-500/10 text-emerald-400 rounded-2xl flex items-center justify-center text-3xl mb-6 group-hover:scale-110 transition shadow-inner">🤝</div>
                <h3 className="text-2xl font-bold text-white mb-2">Donor Hub</h3>
                <p className="text-slate-400 text-sm mb-8 leading-relaxed">Contribute clothing, food, books, or electronics. Use AI camera detection & cart management.</p>
                <span className="mt-auto inline-block bg-emerald-600 text-white px-6 py-3 rounded-xl font-semibold text-sm hover:bg-emerald-500 transition shadow-lg shadow-emerald-600/20 w-full">Access Donor Portal</span>
              </div>

              {/* 2. NGO Portal */}
              <div 
                onClick={() => handleOpenPortal('ngo')} 
                className="bg-slate-900/90 backdrop-blur-md rounded-3xl p-8 shadow-2xl hover:shadow-teal-500/10 transition duration-300 transform hover:-translate-y-2 cursor-pointer border border-slate-800 hover:border-teal-500/50 flex flex-col items-center text-center group"
              >
                <div className="w-16 h-16 bg-teal-500/10 text-teal-400 rounded-2xl flex items-center justify-center text-3xl mb-6 group-hover:scale-110 transition shadow-inner">🏛️</div>
                <h3 className="text-2xl font-bold text-white mb-2">NGO Network</h3>
                <p className="text-slate-400 text-sm mb-8 leading-relaxed">Register your organization, track incoming donations, and publish urgent item demand records.</p>
                <span className="mt-auto inline-block bg-teal-600 text-white px-6 py-3 rounded-xl font-semibold text-sm hover:bg-teal-500 transition shadow-lg shadow-teal-600/20 w-full">Access NGO Portal</span>
              </div>

              {/* 3. Admin Portal */}
              <div 
                onClick={() => handleOpenPortal('admin')} 
                className="bg-slate-900/90 backdrop-blur-md rounded-3xl p-8 shadow-2xl hover:shadow-cyan-500/10 transition duration-300 transform hover:-translate-y-2 cursor-pointer border border-slate-800 hover:border-cyan-500/50 flex flex-col items-center text-center group"
              >
                <div className="w-16 h-16 bg-cyan-500/10 text-cyan-400 rounded-2xl flex items-center justify-center text-3xl mb-6 group-hover:scale-110 transition shadow-inner">⚡</div>
                <h3 className="text-2xl font-bold text-white mb-2">Admin Control</h3>
                <p className="text-slate-400 text-sm mb-8 leading-relaxed">Manage multi-tenant PostgreSQL databases, verify model inference logs, and oversee system analytics.</p>
                <span className="mt-auto inline-block bg-cyan-600 text-white px-6 py-3 rounded-xl font-semibold text-sm hover:bg-cyan-500 transition shadow-lg shadow-cyan-600/20 w-full">Access Admin Portal</span>
              </div>

            </div>
          </div>
        ) : (
          /* VIEW 2: DYNAMIC AUTH FORM (Login / Signup with Google Auth) */
          <div className="w-full max-w-md bg-slate-900 rounded-3xl shadow-2xl overflow-hidden border border-slate-800 p-8">
            <div className="text-center mb-6">
              <div className="text-4xl mb-2">
                {currentRole === 'donor' ? '🤝' : currentRole === 'ngo' ? '🏛️' : '⚡'}
              </div>
              <h2 className="text-2xl font-bold text-white capitalize">{currentRole} Portal</h2>
              <p className="text-xs text-slate-400 mt-1">
                {currentMode === 'login' ? 'Sign in to access your dashboard' : 'Fill in your details to create an account'}
              </p>
            </div>

            {/* Google Signup / Login Button */}
            <button 
              type="button" 
              onClick={handleGoogleAuth}
              className="w-full mb-6 py-3 px-4 bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium rounded-xl border border-slate-700 transition flex items-center justify-center space-x-3 text-sm shadow-sm"
            >
              <svg className="w-5 h-5" viewBox="0 0 24 24">
                <path fill="#EA4335" d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.8 14.8 1 12 1 7.4 1 3.5 3.6 1.6 7.4l3.7 2.9C6.2 7.1 8.9 5 12 5z"/>
                <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.8z"/>
                <path fill="#FBBC05" d="M5.3 14.7c-.2-.7-.4-1.5-.4-2.7s.2-2 .4-2.7L1.6 6.4C.6 8.4 0 10.6 0 13s.6 4.6 1.6 6.6l3.7-2.9z"/>
                <path fill="#34A853" d="M12 23c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3.1 0-5.8-2.1-6.7-5L1.6 16C3.5 19.8 7.4 23 12 23z"/>
              </svg>
              <span>Continue with Google</span>
            </button>

            <div className="relative flex py-2 items-center mb-4">
              <div className="flex-grow border-t border-slate-800"></div>
              <span className="flex-shrink mx-4 text-slate-500 text-xs uppercase tracking-wider">Or continue with email</span>
              <div className="flex-grow border-t border-slate-800"></div>
            </div>

            {/* Tab Switcher */}
            {currentRole !== 'admin' && (
              <div className="flex bg-slate-800 p-1.5 rounded-xl mb-6 border border-slate-700">
                <button 
                  onClick={() => setCurrentMode('login')} 
                  className={`flex-1 py-2 text-xs font-semibold rounded-lg transition ${currentMode === 'login' ? 'bg-slate-900 text-white shadow' : 'text-slate-400 hover:text-white'}`}
                >
                  Sign In
                </button>
                <button 
                  onClick={() => setCurrentMode('signup')} 
                  className={`flex-1 py-2 text-xs font-semibold rounded-lg transition ${currentMode === 'signup' ? 'bg-slate-900 text-white shadow' : 'text-slate-400 hover:text-white'}`}
                >
                  Register
                </button>
              </div>
            )}

            {/* Detailed Registration Form */}
            <form onSubmit={handleSubmit} className="space-y-3.5">
              {currentMode === 'signup' && currentRole !== 'admin' && (
                <>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">
                      {currentRole === 'ngo' ? 'Organization Name' : 'Full Name'}
                    </label>
                    <input 
                      type="text" 
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required 
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                      placeholder={currentRole === 'ngo' ? "Hope Foundation NGO" : "John Doe"} 
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Phone Number</label>
                    <input 
                      type="tel" 
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      required 
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                      placeholder="+91 98765 43210" 
                    />
                  </div>

                  {currentRole === 'ngo' && (
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">NGO Registration Number</label>
                      <input 
                        type="text" 
                        value={regNumber}
                        onChange={(e) => setRegNumber(e.target.value)}
                        required 
                        className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                        placeholder="NGO-2026-XXXXX" 
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Pickup / Office Address</label>
                    <input 
                      type="text" 
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      required 
                      className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                      placeholder="Street, City, Pincode" 
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Email Address</label>
                <input 
                  type="email" 
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required 
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                  placeholder="name@example.com" 
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-400 uppercase mb-1">Password</label>
                <input 
                  type="password" 
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required 
                  className="w-full px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm" 
                  placeholder="••••••••" 
                />
              </div>

              <button 
                type="submit" 
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-xl transition shadow-lg shadow-emerald-600/30 text-sm mt-2"
              >
                {currentMode === 'login' ? 'Sign In' : 'Complete Registration'}
              </button>
            </form>
          </div>
        )}

      </main>

      {/* Footer */}
      <footer className="w-full py-4 text-center text-xs text-slate-500 border-t border-slate-800/60">
        AI-Bridge Network | Infosys Springboard 7.0 Internship Project &copy; 2026
      </footer>

    </div>
  );
}

// Automatically mount component for Vite
if (typeof document !== 'undefined') {
  const rootElement = document.getElementById('root');
  if (rootElement) {
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <AuthPortal />
      </React.StrictMode>
    );
  }
}