/*
 * mKittenWorker.js - runs mKittenSngu.js outside the page, so the page does not freeze.
 * INPUT message: {nId, sText, sVoice, nSpeed}
 * OUTPUT message: {nId, aSamples, sIpa} or {nId, sError}
 */
import * as oOrt from './ort.wasm.bundle.min.js'
import {fLoadKitten, fSnguToIpa} from './mKittenSngu.js'

let oKittenP = null // promise of the loaded model

oOrt.env.wasm.numThreads = 1

async function fFetch(sFile) {
  const oResponse = await fetch(new URL(sFile, import.meta.url))
  if (!oResponse.ok) throw new Error(sFile + ': ' + oResponse.status)
  return oResponse
}

async function fLoad() {
  const [model, voices, vocab] = await Promise.all([
    fFetch('kitten_tts_2_pico_it.onnx').then(o => o.arrayBuffer()),
    fFetch('voices_it.npz').then(o => o.arrayBuffer()),
    fFetch('vocab.json').then(o => o.json())
  ])
  // given as bytes, because synagonism.net does not send the type of .wasm files
  oOrt.env.wasm.wasmBinary = await fFetch('./ort-wasm-simd-threaded.wasm').then(o => o.arrayBuffer())
  return fLoadKitten(oOrt, {model, voices: [voices], vocab})
}

self.onmessage = async function(oEvtIn) {
  const {nId, sText, sVoice, nSpeed} = oEvtIn.data
  try {
    // a failed load is tried again at the next word
    oKittenP ??= fLoad().catch(oErr => { oKittenP = null; throw oErr })
    const
      oKitten = await oKittenP,
      sIpa = fSnguToIpa(sText),
      aSamples = Float32Array.from(await oKitten.speakIpa(sIpa, sVoice, nSpeed)),
      nPeak = aSamples.reduce((n, s) => Math.max(n, Math.abs(s)), 0.001)
    // same loudness for all voices, some of them exceed 1
    for (let n = 0; n < aSamples.length; n++) aSamples[n] *= 0.9 / nPeak
    self.postMessage({nId, aSamples, sIpa}, [aSamples.buffer])
  } catch (oErr) {
    self.postMessage({nId, sError: String(oErr.message || oErr)})
  }
}
