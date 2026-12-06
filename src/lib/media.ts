const placeholders = new WeakSet<MediaStreamTrack>();
export const isPlaceholder = (track?: MediaStreamTrack) =>
  !track || placeholders.has(track);
export async function prepareStream(source?: MediaStream) {
  const stream = source || new MediaStream();
  let audio: AudioContext | undefined;
  if (!stream.getVideoTracks().length) {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#242335";
    ctx.fillRect(0, 0, 640, 360);
    const track = canvas.captureStream(1).getVideoTracks()[0];
    track.enabled = false;
    placeholders.add(track);
    stream.addTrack(track);
  }
  if (!stream.getAudioTracks().length) {
    audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    gain.gain.value = 0;
    oscillator.connect(gain);
    const destination = audio.createMediaStreamDestination();
    gain.connect(destination);
    oscillator.start();
    const track = destination.stream.getAudioTracks()[0];
    track.enabled = false;
    placeholders.add(track);
    stream.addTrack(track);
  }
  return {
    stream,
    cleanup: () => {
      stream.getTracks().forEach((t) => t.stop());
      void audio?.close();
    },
  };
}
