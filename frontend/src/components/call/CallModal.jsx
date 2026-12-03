import { useEffect, useRef, useState } from 'react';
import { Phone, PhoneOff, Mic, MicOff, Video, VideoOff, Volume2, Volume1 } from 'lucide-react';
import { useCall } from '../../context/CallContext';
import Avatar from '../ui/Avatar';
import toast from 'react-hot-toast';

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
  const secs = (seconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

export default function CallModal() {
  const {
    callState,
    callType,
    peerUser,
    localStream,
    remoteStream,
    isMuted,
    isCameraOff,
    callDuration,
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleCamera,
  } = useCall();

  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const [isLoudSpeaker, setIsLoudSpeaker] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);

  useEffect(() => {
    if (localVideoRef.current && localStream) {
      localVideoRef.current.srcObject = localStream;
    }
  }, [localStream, callState]);

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) {
      remoteVideoRef.current.srcObject = remoteStream;
      remoteVideoRef.current.play().catch(() => {});
    }
    if (remoteAudioRef.current && remoteStream) {
      remoteAudioRef.current.srcObject = remoteStream;
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1.0;
      remoteAudioRef.current.play()
        .then(() => setAudioBlocked(false))
        .catch(() => setAudioBlocked(true));
    }

    // Cleanup Web Audio gain pipeline when stream/call ends
    return () => {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        gainNodeRef.current = null;
      }
      setIsLoudSpeaker(false);
      setAudioBlocked(false);
    };
  }, [remoteStream, callState]);

  const handleUnlockAudio = () => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1.0;
      remoteAudioRef.current.play()
        .then(() => setAudioBlocked(false))
        .catch(() => {});
    }
  };

  const toggleLoudSpeaker = async () => {
    const nextLoud = !isLoudSpeaker;
    setIsLoudSpeaker(nextLoud);

    // 1. Try routing to speaker audiooutput device if supported by browser
    if (remoteAudioRef.current && typeof remoteAudioRef.current.setSinkId === 'function' && navigator.mediaDevices?.enumerateDevices) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        if (outputs.length > 1) {
          const speakerDev = outputs.find((d) => /speaker/i.test(d.label)) || outputs[outputs.length - 1];
          const targetSink = nextLoud ? speakerDev.deviceId : 'default';
          await remoteAudioRef.current.setSinkId(targetSink).catch(() => {});
        }
      } catch (_) {}
    }

    // 2. Apply Web Audio API Gain Boost (2.5x loud voice with compressor)
    if (remoteStream && remoteStream.getAudioTracks().length > 0) {
      try {
        if (nextLoud) {
          if (!audioCtxRef.current) {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            const ctx = new AudioCtx();
            const source = ctx.createMediaStreamSource(remoteStream);
            const gainNode = ctx.createGain();
            const compressor = ctx.createDynamicsCompressor();
            gainNode.gain.value = 2.6;
            source.connect(gainNode);
            gainNode.connect(compressor);
            compressor.connect(ctx.destination);
            audioCtxRef.current = ctx;
            gainNodeRef.current = gainNode;
          } else {
            if (audioCtxRef.current.state === 'suspended') {
              await audioCtxRef.current.resume();
            }
            if (gainNodeRef.current) gainNodeRef.current.gain.value = 2.6;
          }
          // Mute raw <audio>/<video> elements so Web Audio handles boosted output without echo
          if (remoteAudioRef.current) remoteAudioRef.current.muted = true;
        } else {
          if (gainNodeRef.current) gainNodeRef.current.gain.value = 0;
          if (remoteAudioRef.current) remoteAudioRef.current.muted = false;
        }
      } catch (err) {
        console.warn('Loud speaker boost fallback:', err);
      }
    }

    toast(nextLoud ? 'Loud Speaker ON 🔊' : 'Normal Volume 🔈', { duration: 1500 });
  };

  if (callState === 'idle') return null;

  const peerName = peerUser?.firstName
    ? `${peerUser.firstName} ${peerUser.lastName || ''}`.trim()
    : peerUser?.username || 'SocialWave User';

  // Incoming Call Popup
  if (callState === 'ringing') {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
        <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-xs p-6 text-center space-y-5 animate-fade-in">
          <div className="relative inline-flex items-center justify-center">
            <span className="absolute w-24 h-24 rounded-full bg-[#1877F2]/20 animate-ping" />
            <Avatar src={peerUser?.avatar} name={peerName} size="2xl" ring ringColor="ring-[#1877F2]" />
          </div>

          <div>
            <h3 className="text-lg font-bold text-[#050505]">{peerName}</h3>
            <p className="text-sm text-[#65676B] mt-1">
              Incoming {callType === 'video' ? 'Video' : 'Audio'} Call...
            </p>
          </div>

          <div className="flex items-center justify-center gap-6 pt-2">
            <button
              type="button"
              onClick={rejectCall}
              className="w-14 h-14 rounded-full bg-red-500 hover:bg-red-600 text-white flex items-center justify-center shadow-lg transition-transform hover:scale-105 cursor-pointer"
              title="Decline"
            >
              <PhoneOff className="w-6 h-6" />
            </button>
            <button
              type="button"
              onClick={acceptCall}
              className="w-14 h-14 rounded-full bg-green-500 hover:bg-green-600 text-white flex items-center justify-center shadow-lg transition-transform hover:scale-105 cursor-pointer"
              title="Accept"
            >
              {callType === 'video' ? <Video className="w-6 h-6" /> : <Phone className="w-6 h-6" />}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Active / Calling Screen
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4">
      {/* Hidden audio element ensures audio plays reliably for both audio and video calls */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      <div className="relative w-full max-w-2xl h-[75vh] max-h-[600px] bg-gradient-to-b from-[#1c2331] to-[#11151e] rounded-2xl shadow-2xl border border-white/10 overflow-hidden flex flex-col justify-between">
        {/* Remote Video (if video call & stream ready) */}
        {callType === 'video' && remoteStream ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            muted
            className="absolute inset-0 w-full h-full object-cover"
          />
        ) : (
          /* Audio Call or Calling Waiting Screen */
          <div className="flex-1 flex flex-col items-center justify-center text-center p-6 z-10">
            <div className="relative inline-flex items-center justify-center mb-4">
              {callState === 'calling' && (
                <span className="absolute w-28 h-28 rounded-full bg-[#1877F2]/30 animate-ping" />
              )}
              <Avatar src={peerUser?.avatar} name={peerName} size="2xl" ring ringColor="ring-white/30" />
            </div>
            <h3 className="text-xl font-bold text-white">{peerName}</h3>
            <p className="text-sm text-gray-300 mt-1">
              {callState === 'calling'
                ? `Calling (${callType === 'video' ? 'Video' : 'Audio'})...`
                : formatDuration(callDuration)}
            </p>
          </div>
        )}

        {/* Top Bar Overlay during Video Call */}
        {callType === 'video' && remoteStream && (
          <div className="relative z-10 p-4 bg-gradient-to-b from-black/60 to-transparent flex items-center justify-between text-white">
            <div className="flex items-center gap-2.5">
              <Avatar src={peerUser?.avatar} name={peerName} size="sm" />
              <div>
                <p className="text-sm font-semibold leading-tight">{peerName}</p>
                <p className="text-xs text-gray-200">{formatDuration(callDuration)}</p>
              </div>
            </div>
          </div>
        )}

        {/* Local Picture-in-Picture Video */}
        {callType === 'video' && localStream && localStream.getVideoTracks().length > 0 && !isCameraOff && (
          <div className="absolute bottom-24 right-4 z-20 w-28 sm:w-36 aspect-[3/4] rounded-xl overflow-hidden shadow-2xl border-2 border-white/40 bg-black">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover -scale-x-100"
            />
          </div>
        )}

        {/* Bottom Call Controls */}
        <div className="relative z-20 p-5 bg-gradient-to-t from-black/80 via-black/40 to-transparent flex flex-col items-center gap-3">
          {audioBlocked && (
            <button
              type="button"
              onClick={handleUnlockAudio}
              className="px-4 py-1.5 rounded-full bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold shadow-lg animate-bounce cursor-pointer"
            >
              🔊 Tap here to hear voice
            </button>
          )}
          <div className="flex items-center justify-center gap-5">
          <button
            type="button"
            onClick={toggleMute}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isMuted
                ? 'bg-white text-[#050505]'
                : 'bg-white/20 hover:bg-white/30 text-white'
            }`}
            title={isMuted ? 'Unmute' : 'Mute'}
          >
            {isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <button
            type="button"
            onClick={toggleLoudSpeaker}
            className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isLoudSpeaker
                ? 'bg-[#1877F2] text-white ring-2 ring-white/70'
                : 'bg-white/20 hover:bg-white/30 text-white'
            }`}
            title={isLoudSpeaker ? 'Loud Speaker ON (Click for Normal)' : 'Turn On Loud Speaker'}
          >
            {isLoudSpeaker ? <Volume2 className="w-5 h-5" /> : <Volume1 className="w-5 h-5" />}
          </button>

          {callType === 'video' && (
            <button
              type="button"
              onClick={toggleCamera}
              className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                isCameraOff
                  ? 'bg-white text-[#050505]'
                  : 'bg-white/20 hover:bg-white/30 text-white'
              }`}
              title={isCameraOff ? 'Turn Camera On' : 'Turn Camera Off'}
            >
              {isCameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
            </button>
          )}

          <button
            type="button"
            onClick={endCall}
            className="w-14 h-12 rounded-full bg-red-500 hover:bg-red-600 text-white flex items-center justify-center shadow-lg transition-transform hover:scale-105 cursor-pointer"
            title="End Call"
          >
            <PhoneOff className="w-5 h-5" />
          </button>
          </div>
        </div>
      </div>
    </div>
  );
}
