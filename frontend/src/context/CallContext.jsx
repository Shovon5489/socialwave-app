import { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from '../hooks/useAuth';
import toast from 'react-hot-toast';

const CallContext = createContext(null);

const ICE_SERVERS = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

function getSocketBaseUrl() {
  const apiUrl = import.meta.env.VITE_API_URL || 'https://socialwave-app.onrender.com/api';
  return apiUrl.replace(/\/api\/?$/, '');
}

export function CallProvider({ children }) {
  const { user } = useAuth();

  const [callState, setCallState] = useState('idle'); // idle | calling | ringing | connected
  const [callType, setCallType] = useState('video'); // audio | video
  const [peerUser, setPeerUser] = useState(null);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [callDuration, setCallDuration] = useState(0);
  const [onlineUserIds, setOnlineUserIds] = useState([]);

  const socketRef = useRef(null);
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteStreamRef = useRef(new MediaStream());
  const incomingOfferRef = useRef(null);
  const pendingCandidatesRef = useRef([]);
  const peerUserRef = useRef(null);
  const callStateRef = useRef('idle');

  useEffect(() => {
    peerUserRef.current = peerUser;
  }, [peerUser]);

  useEffect(() => {
    callStateRef.current = callState;
  }, [callState]);

  const cleanupCall = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
    }
    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.ontrack = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    incomingOfferRef.current = null;
    pendingCandidatesRef.current = [];
    remoteStreamRef.current = new MediaStream();
    setLocalStream(null);
    setRemoteStream(null);
    setPeerUser(null);
    setCallState('idle');
    setIsMuted(false);
    setIsCameraOff(false);
    setCallDuration(0);
  }, []);

  // Call duration timer
  useEffect(() => {
    if (callState !== 'connected') {
      setCallDuration(0);
      return;
    }
    const timer = setInterval(() => {
      setCallDuration((d) => d + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [callState]);

  const createPeerConnection = useCallback((targetUserId) => {
    const pc = new RTCPeerConnection(ICE_SERVERS);

    pc.onicecandidate = (event) => {
      if (event.candidate && socketRef.current) {
        socketRef.current.emit('call:ice-candidate', {
          to: targetUserId,
          candidate: event.candidate,
        });
      }
    };

    pc.ontrack = (event) => {
      const incomingTrack = event.track;
      if (incomingTrack) {
        if (!remoteStreamRef.current.getTracks().some((t) => t.id === incomingTrack.id)) {
          remoteStreamRef.current.addTrack(incomingTrack);
        }
        setRemoteStream(new MediaStream(remoteStreamRef.current.getTracks()));
      } else if (event.streams && event.streams[0]) {
        setRemoteStream(event.streams[0]);
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        cleanupCall();
      }
    };

    pcRef.current = pc;
    return pc;
  }, [cleanupCall]);

  const flushPendingCandidates = async (pc) => {
    while (pendingCandidatesRef.current.length > 0) {
      const candidate = pendingCandidatesRef.current.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('ICE candidate error:', err);
      }
    }
  };

  // Connect Socket.io when user is authenticated
  useEffect(() => {
    const userId = (user?._id || user?.id)?.toString();
    if (!userId) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      return;
    }

    const token = localStorage.getItem('token');
    const socket = io(getSocketBaseUrl(), {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('register-user', userId);
    });

    socket.on('online-users', (ids) => {
      setOnlineUserIds(Array.isArray(ids) ? ids : []);
    });

    socket.on('call:incoming', ({ from, offer, callType: incomingType, caller }) => {
      if (callStateRef.current !== 'idle') {
        socket.emit('call:reject', { to: from });
        return;
      }
      incomingOfferRef.current = offer;
      setCallType(incomingType || 'video');
      setPeerUser(caller || { _id: from, firstName: 'User', lastName: '' });
      setCallState('ringing');
    });

    socket.on('call:answered', async ({ answer }) => {
      try {
        if (pcRef.current) {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(answer));
          await flushPendingCandidates(pcRef.current);
          setCallState('connected');
        }
      } catch (err) {
        console.error('Failed to handle call answer:', err);
        toast.error('Failed to connect call');
        cleanupCall();
      }
    });

    socket.on('call:ice-candidate', async ({ candidate }) => {
      if (!candidate) return;
      if (pcRef.current && pcRef.current.remoteDescription) {
        try {
          await pcRef.current.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (err) {
          console.warn('Error adding ICE candidate:', err);
        }
      } else {
        pendingCandidatesRef.current.push(candidate);
      }
    });

    socket.on('call:unavailable', ({ reason }) => {
      toast.error(reason || 'User is currently offline');
      cleanupCall();
    });

    socket.on('call:rejected', () => {
      toast('Call declined', { icon: '📵' });
      cleanupCall();
    });

    socket.on('call:ended', () => {
      toast('Call ended', { icon: '📞' });
      cleanupCall();
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user?._id, user?.id, cleanupCall]);

  const acquireMediaStream = async (type) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('Browser media unavailable — joining in listen-only mode', { icon: '🎧' });
      return new MediaStream();
    }

    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };

    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: type === 'video',
      });
    } catch (err) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        throw err;
      }

      // If video failed (e.g. no webcam), fallback to audio-only
      if (type === 'video') {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
          toast('Camera not found — continuing with audio only', { icon: '🎙️' });
          return audioOnly;
        } catch (audioErr) {
          if (audioErr.name === 'NotAllowedError' || audioErr.name === 'PermissionDeniedError') {
            throw audioErr;
          }
        }
      }

      // Neither mic nor camera found/readable -> allow call in listen/view-only mode
      toast('No microphone or camera detected — joining in listen-only mode', { icon: '🎧' });
      return new MediaStream();
    }
  };

  const attachTracksOrTransceivers = (pc, stream, type) => {
    const audioTracks = stream.getAudioTracks();
    const videoTracks = stream.getVideoTracks();

    if (audioTracks.length > 0) {
      audioTracks.forEach((t) => pc.addTrack(t, stream));
    } else {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    if (type === 'video') {
      if (videoTracks.length > 0) {
        videoTracks.forEach((t) => pc.addTrack(t, stream));
      } else {
        pc.addTransceiver('video', { direction: 'recvonly' });
      }
    }
  };

  const startCall = async (targetUser, type = 'video') => {
    const targetId = (targetUser?._id || targetUser?.id)?.toString();
    if (!targetId) return;
    if (!socketRef.current?.connected) {
      toast.error('Call server connecting... please try again in a moment');
      return;
    }
    if (callStateRef.current !== 'idle') {
      toast.error('Already in a call');
      return;
    }

    try {
      const stream = await acquireMediaStream(type);

      localStreamRef.current = stream;
      setLocalStream(stream);
      setCallType(type);
      setPeerUser(targetUser);
      setCallState('calling');

      const pc = createPeerConnection(targetId);
      attachTracksOrTransceivers(pc, stream, type);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      socketRef.current.emit('call:initiate', {
        to: targetId,
        offer,
        callType: type,
        caller: {
          _id: user?._id || user?.id,
          firstName: user?.firstName,
          lastName: user?.lastName,
          username: user?.username,
          avatar: user?.avatar,
        },
      });
    } catch (err) {
      console.error('Error starting call:', err);
      toast.error('Please allow microphone/camera permission in your browser to make a call');
      cleanupCall();
    }
  };

  const acceptCall = async () => {
    const callerId = (peerUserRef.current?._id || peerUserRef.current?.id)?.toString();
    const offer = incomingOfferRef.current;
    if (!callerId || !offer) return;

    try {
      const stream = await acquireMediaStream(callType);

      localStreamRef.current = stream;
      setLocalStream(stream);

      const pc = createPeerConnection(callerId);
      if (stream.getTracks().length > 0) {
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      }

      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      await flushPendingCandidates(pc);

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      socketRef.current?.emit('call:answer', {
        to: callerId,
        answer,
      });

      setCallState('connected');
    } catch (err) {
      console.error('Error accepting call:', err);
      const isPerm = err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError';
      toast.error(
        isPerm
          ? 'Please allow microphone/camera permission in your browser to answer'
          : `Could not answer call: ${err.message || 'Unknown error'}`
      );
      socketRef.current?.emit('call:reject', { to: callerId });
      cleanupCall();
    }
  };

  const rejectCall = () => {
    const callerId = (peerUserRef.current?._id || peerUserRef.current?.id)?.toString();
    if (callerId && socketRef.current) {
      socketRef.current.emit('call:reject', { to: callerId });
    }
    cleanupCall();
  };

  const endCall = () => {
    const targetId = (peerUserRef.current?._id || peerUserRef.current?.id)?.toString();
    if (targetId && socketRef.current) {
      socketRef.current.emit('call:end', { to: targetId });
    }
    cleanupCall();
  };

  const toggleMute = () => {
    if (!localStreamRef.current) return;
    const nextMuted = !isMuted;
    localStreamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = !nextMuted;
    });
    setIsMuted(nextMuted);
  };

  const toggleCamera = () => {
    if (!localStreamRef.current) return;
    const nextOff = !isCameraOff;
    localStreamRef.current.getVideoTracks().forEach((track) => {
      track.enabled = !nextOff;
    });
    setIsCameraOff(nextOff);
  };

  return (
    <CallContext.Provider
      value={{
        callState,
        callType,
        peerUser,
        localStream,
        remoteStream,
        isMuted,
        isCameraOff,
        callDuration,
        onlineUserIds,
        startCall,
        acceptCall,
        rejectCall,
        endCall,
        toggleMute,
        toggleCamera,
      }}
    >
      {children}
    </CallContext.Provider>
  );
}

export const useCall = () => {
  const ctx = useContext(CallContext);
  if (!ctx) {
    throw new Error('useCall must be used within a CallProvider');
  }
  return ctx;
};
