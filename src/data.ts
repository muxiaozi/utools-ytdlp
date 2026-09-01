import { ComponentMetadata } from './types';

export const componentMetadataList: {
  windows: ComponentMetadata;
  macos: ComponentMetadata;
  linux: ComponentMetadata;
} = {
  windows: {
    ytdlp: {
      url: 'https://pan.cheshuimanong.com/f/v2ofp/yt-dlp.exe',
      sha256:
        '66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a',
    },
    ffmpeg: {
      url: 'https://pan.cheshuimanong.com/f/BMpSV/ffmpeg_win64.exe',
      sha256:
        'c71fcbec931c810dccd46826c59129139f378029dee372f200f12b6f1dac5758',
    },
    deno: {
      url: 'https://pan.cheshuimanong.com/f/MAMTb/deno_win64.exe',
      sha256:
        '3e367a556068d04e02854add2295a68e7f1cfe6e3e1353027907fd3a0f1b8580',
    },
    aria2c: {
      url: '',
      sha256: '',
    },
  },
  macos: {
    ytdlp: {
      url: 'https://pan.cheshuimanong.com/f/4RZI4/yt-dlp_macos',
      sha256:
        '0f192b7ec147ab6288885d6351d9ab67367640029b4377576ef46dd79cf7b202',
    },
    ffmpeg: {
      url: 'https://pan.cheshuimanong.com/f/QKZfk/ffmpeg_macos',
      sha256:
        '430d60fbf419dab28daee9b679e7929a31ee9bae53f6e42e8ae26b725584290f',
    },
    deno: {
      url: 'https://pan.cheshuimanong.com/f/KpgIb/deno_macos',
      sha256:
        'e3e2594f530eefc1cbb7a789558ad592f34801ff71568b6d0e599b1f89684a6c',
    },
    aria2c: {
      url: '',
      sha256: '',
    },
  },
  linux: {
    ytdlp: {
      url: 'https://pan.cheshuimanong.com/f/a5rHJ/yt-dlp_linux',
      sha256:
        '58162f9bfdc27458ea47bfcb311cf47028f17d8154a8bf7d689861d46399230a',
    },
    ffmpeg: {
      url: 'https://pan.cheshuimanong.com/f/ePBsj/ffmpeg_linux',
      sha256:
        'dd2b8ce3f716d9c3333f8ba0827aca39dd9400be0780e2f339935a763ead1f36',
    },
    deno: {
      url: 'https://pan.cheshuimanong.com/f/zBMCx/deno_linux',
      sha256:
        'ec7ae322e415fea1a957ff5b6214e1604a298c3c6c81421dedffe9ce9acb37f5',
    },
    aria2c: {
      url: '',
      sha256: '',
    },
  },
};
