import { api } from '../api.js';
import { icons } from '../icons.js';
import { store } from '../state.js';
import { h, renderAvatar, showToast } from '../utils.js';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];

let activeCall = null;
let ringAudioCtx = null;
let ringLoopTimer = null;

function createCallId() {
  return `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function sendSignal(targetUsername, callId, callType, signalType, payload = null) {
  await api.post('/api/calls/signal', {
    target_username: targetUsername,
    call_id: callId,
    call_type: callType,
    signal_type: signalType,
    payload,
  });
}

function getAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!ringAudioCtx) {
    ringAudioCtx = new Ctx();
  }
  if (ringAudioCtx.state === 'suspended') {
    ringAudioCtx.resume().catch(() => {});
  }
  return ringAudioCtx;
}

function playToneBurst(freqs, durationSec, gainLevel = 0.08) {
  const ctx = getAudioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(gainLevel, now + 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  gain.connect(ctx.destination);

  for (const freq of freqs) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }
}

function startIncomingRingtone() {
  stopRingtones();
  const playChime = () => {
    // Pleasant WhatsApp-like dual-tone ring cadence
    playToneBurst([523.25, 659.25], 0.28, 0.12);
    setTimeout(() => playToneBurst([659.25, 783.99], 0.35, 0.12), 300);
    if (navigator.vibrate) {
      navigator.vibrate([450, 200, 450, 1000]);
    }
  };
  playChime();
  ringLoopTimer = setInterval(playChime, 2400);
}

function startOutgoingRingback() {
  stopRingtones();
  const playDialRing = () => {
    playToneBurst([440, 480], 1.1, 0.05);
  };
  playDialRing();
  ringLoopTimer = setInterval(playDialRing, 3200);
}

function stopRingtones() {
  if (ringLoopTimer) {
    clearInterval(ringLoopTimer);
    ringLoopTimer = null;
  }
  if (navigator.vibrate) {
    try {
      navigator.vibrate(0);
    } catch {
      // ignore
    }
  }
  try {
    if (window.PixGramNative?.stopRingtone) {
      window.PixGramNative.stopRingtone();
    }
  } catch {
    // ignore
  }
}

function cleanupCall() {
  stopRingtones();
  if (!activeCall) return;
  if (activeCall.timerInterval) clearInterval(activeCall.timerInterval);
  if (activeCall.ringTimeout) clearTimeout(activeCall.ringTimeout);
  if (activeCall.pc) {
    try {
      activeCall.pc.close();
    } catch {
      // ignore
    }
  }
  if (activeCall.localStream) {
    for (const track of activeCall.localStream.getTracks()) track.stop();
  }
  if (activeCall.overlay) activeCall.overlay.remove();
  if (activeCall.browserNotif) {
    try {
      activeCall.browserNotif.close();
    } catch {
      // ignore
    }
  }
  activeCall = null;
}

function renderCallOverlay(peer, callType, initialStatus) {
  const root = document.getElementById('call-root');
  if (!root) return null;
  root.innerHTML = '';

  const remoteVideo = h('video', {
    className: 'call-remote-video',
    autoplay: true,
    playsInline: true,
    style: { display: callType === 'video' ? 'block' : 'none' },
  });
  const localVideo = h('video', {
    className: 'call-local-video',
    autoplay: true,
    muted: true,
    playsInline: true,
    style: { display: callType === 'video' ? 'block' : 'none' },
  });

  const statusText = h('div', { style: { fontSize: '15px', opacity: 0.88 } }, initialStatus);
  const centerInfo = h(
    'div',
    { className: 'call-center-info' },
    renderAvatar(peer.avatar_url, 96, { ring: true }),
    h('div', { style: { fontSize: '22px', fontWeight: 700 } }, `@${peer.username}`),
    statusText
  );

  const controlsBar = h('div', { className: 'call-controls-bar' });
  const overlay = h('div', { className: 'call-overlay' }, remoteVideo, localVideo, centerInfo, controlsBar);
  root.appendChild(overlay);

  return { overlay, remoteVideo, localVideo, centerInfo, statusText, controlsBar };
}

function attachInCallControls(ui, state) {
  let micMuted = false;
  let camOff = state.callType !== 'video';

  const micBtn = h(
    'button',
    {
      type: 'button',
      className: 'call-ctrl-btn',
      title: 'Mute / Unmute',
      onClick: () => {
        micMuted = !micMuted;
        if (state.localStream) {
          state.localStream.getAudioTracks().forEach((t) => {
            t.enabled = !micMuted;
          });
        }
        micBtn.classList.toggle('active', micMuted);
        micBtn.innerHTML = '';
        micBtn.appendChild(micMuted ? icons.micOff(22) : icons.mic(22));
      },
    },
    icons.mic(22)
  );

  const camBtn =
    state.callType === 'video'
      ? h(
          'button',
          {
            type: 'button',
            className: 'call-ctrl-btn',
            title: 'Camera On / Off',
            onClick: () => {
              camOff = !camOff;
              if (state.localStream) {
                state.localStream.getVideoTracks().forEach((t) => {
                  t.enabled = !camOff;
                });
              }
              camBtn.classList.toggle('active', camOff);
              camBtn.innerHTML = '';
              camBtn.appendChild(camOff ? icons.videoOff(22) : icons.videoCall(22));
            },
          },
          icons.videoCall(22)
        )
      : null;

  const hangupBtn = h(
    'button',
    {
      type: 'button',
      className: 'call-ctrl-btn hangup',
      title: 'End Call',
      onClick: async () => {
        try {
          await sendSignal(state.peer.username, state.callId, state.callType, 'hangup');
        } catch {
          // ignore
        }
        cleanupCall();
      },
    },
    icons.phoneOff(24)
  );

  ui.controlsBar.innerHTML = '';
  ui.controlsBar.append(micBtn, camBtn, hangupBtn);
}

async function getUserMediaSafe(callType) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera/Mic calls require HTTPS or localhost.');
  }
  return navigator.mediaDevices.getUserMedia({
    audio: true,
    video: callType === 'video' ? { facingMode: 'user' } : false,
  });
}

function createPeerConnection(state, ui) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  if (state.localStream) {
    for (const track of state.localStream.getTracks()) {
      pc.addTrack(track, state.localStream);
    }
  }

  pc.ontrack = (event) => {
    const [remoteStream] = event.streams;
    if (remoteStream) {
      ui.remoteVideo.srcObject = remoteStream;
      if (state.callType === 'video') {
        ui.centerInfo.style.display = 'none';
      }
    }
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendSignal(state.peer.username, state.callId, state.callType, 'ice', event.candidate).catch(
        () => {}
      );
    }
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') {
      stopRingtones();
      const startTs = Date.now();
      ui.statusText.textContent = '00:00';
      if (!state.timerInterval) {
        state.timerInterval = setInterval(() => {
          const sec = Math.floor((Date.now() - startTs) / 1000);
          const mm = String(Math.floor(sec / 60)).padStart(2, '0');
          const ss = String(sec % 60).padStart(2, '0');
          ui.statusText.textContent = `${mm}:${ss}`;
        }, 1000);
      }
    } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      showToast('Call disconnected');
      cleanupCall();
    }
  };

  return pc;
}

export async function startCall(peer, callType = 'video') {
  if (!store.user) return;
  if (activeCall) {
    showToast('Another call is already active', true);
    return;
  }

  const callId = createCallId();
  const ui = renderCallOverlay(peer, callType, 'Requesting camera/mic...');
  const state = {
    callId,
    callType,
    peer,
    role: 'caller',
    accepted: false,
    localStream: null,
    pc: null,
    pendingIce: [],
    timerInterval: null,
    ringTimeout: null,
    browserNotif: null,
    overlay: ui.overlay,
    ui,
  };
  activeCall = state;
  attachInCallControls(ui, state);

  try {
    state.localStream = await getUserMediaSafe(callType);
    ui.localVideo.srcObject = state.localStream;
    ui.statusText.textContent = `Ringing @${peer.username}...`;

    state.pc = createPeerConnection(state, ui);
    await sendSignal(peer.username, callId, callType, 'ringing');
    startOutgoingRingback();

    // Auto-cancel if not answered within 60 seconds
    state.ringTimeout = setTimeout(async () => {
      if (activeCall && activeCall.callId === callId && !activeCall.accepted) {
        try {
          await sendSignal(peer.username, callId, callType, 'hangup');
        } catch {
          // ignore
        }
        showToast(`@${peer.username} did not answer`);
        cleanupCall();
      }
    }, 60000);
  } catch (err) {
    showToast(err.message || 'Could not start call', true);
    cleanupCall();
  }
}

export async function handleCallSignals(signals) {
  if (!signals || !signals.length) return;

  for (const sig of signals) {
    if (sig.signal_type === 'ringing') {
      // Ignore stale ringing if a hangup for same callId is also in this batch
      const hasHangupInBatch = signals.some(
        (other) => other.call_id === sig.call_id && (other.signal_type === 'hangup' || other.signal_type === 'reject')
      );
      if (hasHangupInBatch) continue;

      if (activeCall) {
        sendSignal(sig.caller.username, sig.call_id, sig.call_type, 'reject').catch(() => {});
        continue;
      }

      const ui = renderCallOverlay(
        sig.caller,
        sig.call_type,
        `Incoming ${sig.call_type === 'video' ? 'Video' : 'Voice'} Call...`
      );
      const state = {
        callId: sig.call_id,
        callType: sig.call_type,
        peer: sig.caller,
        role: 'callee',
        accepted: false,
        localStream: null,
        pc: null,
        pendingIce: [],
        timerInterval: null,
        ringTimeout: null,
        browserNotif: null,
        overlay: ui.overlay,
        ui,
      };
      activeCall = state;

      startIncomingRingtone();

      if (
        document.visibilityState !== 'visible' &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        try {
          state.browserNotif = new Notification(
            `Incoming ${sig.call_type === 'video' ? 'Video' : 'Voice'} Call`,
            {
              body: `@${sig.caller.username} is calling you on PixGram`,
              icon: '/icons/icon-192.png',
              requireInteraction: true,
              tag: sig.call_id,
            }
          );
          state.browserNotif.onclick = () => window.focus();
        } catch {
          // ignore
        }
      }

      const declineBtn = h(
        'button',
        {
          type: 'button',
          className: 'call-ctrl-btn hangup',
          title: 'Decline',
          onClick: async () => {
            await sendSignal(sig.caller.username, sig.call_id, sig.call_type, 'reject').catch(() => {});
            cleanupCall();
          },
        },
        icons.phoneOff(24)
      );

      const acceptBtn = h(
        'button',
        {
          type: 'button',
          className: 'call-ctrl-btn accept',
          title: 'Answer',
          onClick: async () => {
            stopRingtones();
            state.accepted = true;
            try {
              ui.statusText.textContent = 'Connecting...';
              state.localStream = await getUserMediaSafe(sig.call_type);
              ui.localVideo.srcObject = state.localStream;
              state.pc = createPeerConnection(state, ui);
              attachInCallControls(ui, state);
              await sendSignal(sig.caller.username, sig.call_id, sig.call_type, 'accept');
            } catch (err) {
              showToast(err.message || 'Microphone/Camera access denied', true);
              await sendSignal(sig.caller.username, sig.call_id, sig.call_type, 'reject').catch(() => {});
              cleanupCall();
            }
          },
        },
        sig.call_type === 'video' ? icons.videoCall(24) : icons.phone(24)
      );

      ui.controlsBar.append(declineBtn, acceptBtn);

      state.ringTimeout = setTimeout(() => {
        if (activeCall && activeCall.callId === sig.call_id && !activeCall.accepted) {
          showToast(`Missed call from @${sig.caller.username}`);
          cleanupCall();
        }
      }, 65000);
      continue;
    }

    if (!activeCall || activeCall.callId !== sig.call_id) continue;

    if (sig.signal_type === 'accept' && activeCall.role === 'caller' && activeCall.pc) {
      stopRingtones();
      activeCall.accepted = true;
      if (activeCall.ringTimeout) {
        clearTimeout(activeCall.ringTimeout);
        activeCall.ringTimeout = null;
      }
      activeCall.ui.statusText.textContent = 'Connecting...';
      const offer = await activeCall.pc.createOffer();
      await activeCall.pc.setLocalDescription(offer);
      await sendSignal(activeCall.peer.username, activeCall.callId, activeCall.callType, 'offer', offer);
    } else if (sig.signal_type === 'offer' && activeCall.pc && sig.payload) {
      await activeCall.pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
      for (const ice of activeCall.pendingIce) {
        await activeCall.pc.addIceCandidate(new RTCIceCandidate(ice)).catch(() => {});
      }
      activeCall.pendingIce = [];
      const answer = await activeCall.pc.createAnswer();
      await activeCall.pc.setLocalDescription(answer);
      await sendSignal(activeCall.peer.username, activeCall.callId, activeCall.callType, 'answer', answer);
    } else if (sig.signal_type === 'answer' && activeCall.pc && sig.payload) {
      await activeCall.pc.setRemoteDescription(new RTCSessionDescription(sig.payload));
      for (const ice of activeCall.pendingIce) {
        await activeCall.pc.addIceCandidate(new RTCIceCandidate(ice)).catch(() => {});
      }
      activeCall.pendingIce = [];
    } else if (sig.signal_type === 'ice' && activeCall.pc && sig.payload) {
      if (activeCall.pc.remoteDescription) {
        await activeCall.pc.addIceCandidate(new RTCIceCandidate(sig.payload)).catch(() => {});
      } else {
        activeCall.pendingIce.push(sig.payload);
      }
    } else if (sig.signal_type === 'reject') {
      showToast(`@${activeCall.peer.username} declined the call`);
      cleanupCall();
    } else if (sig.signal_type === 'hangup') {
      showToast(activeCall.accepted ? 'Call ended' : 'Missed call');
      cleanupCall();
    }
  }
}
