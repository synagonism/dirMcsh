/*
 * mKittenSngu.js - speaks Sinagu with the Kitten-TTS-2-Pico model, locally.
 * The page (or the caller) gives the onnxruntime-web module and the files' bytes,
 * so the same code runs in the browser and in node.
 *
 * Model: https://huggingface.co/KittenML/kitten-tts-2-pico (Apache-2.0)
 * The way of running it in the browser: https://github.com/steveseguin/tts.rocks (MIT)
 */

const
  // letter(s) of Sinagu → IPA-symbol of the model; two-letter ones are tried first
  // [tɕ] and [dʑ] are written with two symbols, because the one-symbol ʨ and ʥ are untrained in the model
  oPhoneme = {
    dh: 'ð', jj: 'dʑ', zz: 'ʑ', gg: 'ɟ', yy: 'ʝ', nn: 'ɲ', ll: 'ʎ',
    th: 'θ', cc: 'tɕ', ss: 'ɕ', kk: 'c', hh: 'ç',
    b: 'b', v: 'v', d: 'd', j: 'ʣ', z: 'z', g: 'ɡ', y: 'ɣ', n: 'n', l: 'l',
    p: 'p', f: 'f', t: 't', c: 'ʦ', s: 's', k: 'k', h: 'h', m: 'm', r: 'r',
    a: 'a', e: 'e', o: 'o', i: 'i', u: 'u'
  },
  sVowels = 'aeoiu',
  nSampleRate = 24000,
  nStyleRows = 510,
  nStyleCols = 256

/**
 * DOING: it splits a word into its phonemes
 * INPUT: 'ddhasse'
 * OUTPUT: ['d','dh','a','ss','e']
 */
function fSplitPhonemes(sWordIn) {
  const aOut = []
  let n = 0
  while (n < sWordIn.length) {
    const s2 = sWordIn.slice(n, n + 2)
    const s = Object.hasOwn(oPhoneme, s2) ? s2 : sWordIn[n]
    if (Object.hasOwn(oPhoneme, s)) aOut.push(s)
    n += s.length
  }
  return aOut
}

/**
 * DOING: it finds the IPA of a Sinagu-text; the stress is on the second-to-last syllable
 * INPUT: 'sinagu, sinagu', {gg: 'ɡj'} (optional other symbols)
 * OUTPUT: 'sinˈaɡu, sinˈaɡu'
 */
function fSnguToIpa(sIn, oOtherIn = {}) {
  return sIn.toLowerCase().replace(/[a-z]+/g, function(sWord) {
    const
      aPhnm = fSplitPhonemes(sWord),
      aVowl = aPhnm.map((s, n) => sVowels.includes(s) ? n : -1).filter(n => n >= 0),
      nStress = aVowl.length > 1 ? aVowl[aVowl.length - 2] : aVowl[0]
    return aPhnm.map((s, n) => (n === nStress ? 'ˈ' : '') + (oOtherIn[s] ?? oPhoneme[s])).join('')
  }).replace(/\s+/g, ' ').trim()
}

/**
 * DOING: it finds the style-tables of the voices in an uncompressed .npz file
 * INPUT: ArrayBuffer
 * OUTPUT: {francesca: Float32Array, ...}
 */
function fReadVoices(oBufferIn) {
  const oView = new DataView(oBufferIn), oOut = {}
  let n = 0
  while (n + 30 < oView.byteLength && oView.getUint32(n, true) === 0x04034b50) {
    const
      nName = oView.getUint16(n + 26, true),
      nExtra = oView.getUint16(n + 28, true),
      sName = new TextDecoder().decode(new Uint8Array(oBufferIn, n + 30, nName)),
      nNpy = n + 30 + nName + nExtra,
      nData = nNpy + 10 + oView.getUint16(nNpy + 8, true),
      nEnd = nData + nStyleRows * nStyleCols * 4
    if (oView.getUint16(n + 8, true) !== 0) throw new Error('The voices file is compressed.')
    oOut[sName.replace('.npy', '')] = new Float32Array(oBufferIn.slice(nData, nEnd))
    n = nEnd
  }
  return oOut
}

/**
 * DOING: it makes the 64-bit sum of the graph 32-bit; onnxruntime-web has no 64-bit CumSum
 */
function fPatchGraph(oBufferIn) {
  const
    aBytes = new Uint8Array(oBufferIn),
    aCast = new TextEncoder().encode('/Cast_3"\x04Cast*\t\n\x02to\x18\x0b')
  for (let n = aBytes.indexOf(aCast[0]); n >= 0; n = aBytes.indexOf(aCast[0], n + 1)) {
    if (aCast.every((b, i) => aBytes[n + i] === b)) {
      aBytes[n + aCast.length - 1] = 1
      return aBytes
    }
  }
  throw new Error('Unexpected Kitten-TTS-2 model.')
}

/**
 * DOING: it prepares the model
 * INPUT: onnxruntime-web, {model: ArrayBuffer, voices: [ArrayBuffer], vocab: object}
 * OUTPUT: {voices: [name], speakIpa(sIpa, sVoice, nSpeed) → Float32Array of 24 kHz samples}
 */
async function fLoadKitten(oOrt, {model, voices, vocab}) {
  const
    oVoices = Object.assign({}, ...voices.map(fReadVoices)),
    oGraph = await oOrt.InferenceSession.create(fPatchGraph(model), {executionProviders: ['wasm']})
  return {
    voices: Object.keys(oVoices),
    async speakIpa(sIpa, sVoice, nSpeed = 1) {
      const aIds = Array.from(sIpa, s => vocab[s]).filter(n => n !== undefined)
      if (!aIds.length) throw new Error('There is nothing to say.')
      // 0 = start|end, 10 = the pause that the model expects before the end
      const
        aInput = [0, ...aIds, 10, 0],
        nRow = Math.min(aInput.length - 1, nStyleRows - 1) * nStyleCols,
        oOut = await oGraph.run({
          input_ids: new oOrt.Tensor('int64', BigInt64Array.from(aInput, BigInt), [1, aInput.length]),
          style: new oOrt.Tensor('float32', oVoices[sVoice].slice(nRow, nRow + nStyleCols), [1, nStyleCols]),
          speed: new oOrt.Tensor('float32', Float32Array.of(nSpeed), [1])
        })
      return oOut.waveform.data
    }
  }
}

export {fLoadKitten, fSnguToIpa, fSplitPhonemes, nSampleRate, oPhoneme}
