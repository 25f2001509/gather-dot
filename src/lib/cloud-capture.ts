import { MeetingRoom } from './room';
import { MeetingRecorder } from './recorder';
import { prepareStream } from './media';
import type { Participant } from '../types';

declare global {
  interface Window {
    gatherChunk?: (data: string) => Promise<void>;
    gatherEvent?: (type: string, value?: string | number) => Promise<void>;
    gatherCapture?: { start: (input: { meetingId: string; title: string; recorderToken: string }) => Promise<void>; stop: () => Promise<void> };
  }
}
// Only the server's isolated browser installs these bindings. No URL contains a room token.
export function installCloudCapture() {
  if (!window.gatherChunk || !window.gatherEvent) {
    document.body.textContent = 'This page is used by an authorized Gather cloud recorder.';
    return;
  }
  let room: MeetingRoom | undefined, recorder: MeetingRecorder | undefined, people: Participant[] = [];
  let cleanup: (() => void) | undefined, stopping = false, ready = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    if (recorder) await recorder.stop();
    room?.stop(false); cleanup?.();
  }
  window.gatherCapture = {
    stop,
    async start(input) {
      const media = await prepareStream(); cleanup = media.cleanup;
      const fail = (error: string) => { void window.gatherEvent!('error', error); };
      const update = () => recorder?.update(people, room!.streams, room!.screens);
      room = new MeetingRoom({ id: input.meetingId, title: input.title, host: false, name: 'Cloud recorder',
        stream: media.stream, cleanup: media.cleanup, recorderToken: input.recorderToken }, {
        participants: p => { people = p; update(); },
        message: () => {}, status: () => {}, error: fail, screen: () => update(),
        ended: () => { void window.gatherEvent!('ended', 'Meeting ended.'); },
        stream: (id) => {
          update();
          if (ready || id !== `gather-${input.meetingId}`) return;
          ready = true;
          void (async () => {
            recorder = new MeetingRecorder({ id: crypto.randomUUID(), meetingId: input.meetingId, title: input.title,
              createdAt: new Date().toISOString(), duration: 0, size: 0, mimeType: '', status: 'recovering' }, fail, {
              chunk: async blob => {
                const bytes = new Uint8Array(await blob.arrayBuffer());
                let str = ''; for (let i = 0; i < bytes.length; i += 32768) str += String.fromCharCode(...bytes.subarray(i, i + 32768));
                await window.gatherChunk!(btoa(str));
              },
            }, { webm: true }); // The recorder service stores and uploads WebM.
            update();
            await recorder.start();
            await window.gatherEvent!('started', Date.now());
          })().catch(e => fail(e.message));
        },
      });
      await room.start();
    },
  };
}
