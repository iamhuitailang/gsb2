// 两个内置键盘布局 + 一组已有短词。
// 键定义:字符串简写 = 普通插入;对象可指定:
//   label  键面文字
//   insert 插入的字符
//   mode   'insert'(默认,普通符号)| 'attach'(附加到光标前的字组)
//   name   提示文字
export const LAYOUTS = [
  {
    id: 'base',
    name: '基础符号',
    rows: [
      ['p', 'b', 't', 'd', 'k', 'ɡ', 'ʔ'],
      ['m', 'n', 'ŋ', 'f', 'v', 'θ', 'ð'],
      ['s', 'z', 'ʃ', 'ʒ', 'h', 'l', 'r', 'j', 'w'],
      ['i', 'ɪ', 'e', 'ɛ', 'æ', 'a', 'ə', 'ʌ'],
      ['u', 'ʊ', 'o', 'ɔ', 'ɒ', 'ɜ'],
      [
        { label: 'ˈ', insert: 'ˈ', name: '主重音' },
        { label: 'ˌ', insert: 'ˌ', name: '次重音' },
        { label: '.', insert: '.', name: '音节间隔' },
        { label: '空格', insert: ' ', name: '空格' },
      ],
    ],
  },
  {
    id: 'diac',
    name: '附加标记',
    rows: [
      [
        { label: '◌̃', insert: '̃', mode: 'attach', name: '鼻化' },
        { label: '◌̥', insert: '̥', mode: 'attach', name: '清化' },
        { label: '◌̬', insert: '̬', mode: 'attach', name: '浊化' },
        { label: '◌̪', insert: '̪', mode: 'attach', name: '齿化' },
        { label: '◌̆', insert: '̆', mode: 'attach', name: '短音' },
        { label: '◌̚', insert: '̚', mode: 'attach', name: '无声除阻' },
      ],
      [
        { label: '◌ʰ', insert: 'ʰ', mode: 'attach', name: '送气' },
        { label: '◌ʷ', insert: 'ʷ', mode: 'attach', name: '唇化' },
        { label: '◌ʲ', insert: 'ʲ', mode: 'attach', name: '腭化' },
        { label: '◌ː', insert: 'ː', mode: 'attach', name: '长音' },
        { label: '◌ˑ', insert: 'ˑ', mode: 'attach', name: '半长音' },
      ],
    ],
  },
];

// 已有短词:覆盖重音、多标记同字、普通空格混排等情形
export const WORDS = [
  { text: 'ˈkʰæt̚', note: 'cat(重音 + 送气 + 无声除阻)' },
  { text: 'pʰiː', note: 'pea(送气 + 长音)' },
  { text: 'ˈθɪŋk', note: 'think(重音)' },
  { text: 'ˈwɔːtə', note: 'water(长音)' },
  { text: 'hæ̃nd', note: 'hand(鼻化)' },
  { text: 'ˈbɒtl̩', note: 'bottle(成音节 l)' },
  { text: 'ñ̥', note: '多标记同字示例' },
  { text: 'ˈsiː ˈjuː', note: 'see you(含普通空格)' },
];
