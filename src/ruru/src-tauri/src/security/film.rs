use std::{
    fs,
    io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::Path,
    sync::Arc,
};

pub const SCALE: u32 = 90_000;
const PAUSE: u64 = SCALE as u64;
const FRAME: u32 = SCALE / 25;
const HEAD: u64 = 16 * 1024 * 1024;
const FRAMES: usize = 500_000;
const VISUAL: usize = 78;
const MATRIX: [u32; 9] = [0x1_0000, 0, 0, 0, 0x1_0000, 0, 0, 0, 0x4000_0000];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Frame {
    place: u64,
    size: u32,
    lasts: u32,
    shift: i32,
    key: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Part {
    pub starts: u64,
    pub plays: u64,
    pub length: u64,
}

pub type Source = Arc<dyn AsRef<Path> + Send + Sync>;

#[derive(Clone)]
pub struct Film {
    file: Source,
    entry: Vec<u8>,
    sets: Vec<u8>,
    frames: Vec<Frame>,
    pauses: Vec<(usize, u64)>,
}

fn wrong(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what)
}

fn damaged(what: &str) -> io::Error {
    io::Error::new(io::ErrorKind::UnexpectedEof, what)
}

struct Bytes<'a>(&'a [u8]);

impl<'a> Bytes<'a> {
    fn take(&mut self, count: usize) -> io::Result<&'a [u8]> {
        let (now, rest) = self
            .0
            .split_at_checked(count)
            .ok_or_else(|| damaged("The recording ends too early."))?;
        self.0 = rest;
        Ok(now)
    }

    fn number(&mut self, bytes: usize) -> io::Result<u64> {
        let read = self.take(bytes)?;
        Ok(read.iter().fold(0, |all, b| all << 8 | u64::from(*b)))
    }

    fn u32(&mut self) -> io::Result<u32> {
        Ok(self.number(4)? as u32)
    }

    fn boxed(&mut self) -> io::Result<Option<([u8; 4], Self)>> {
        if self.0.len() < 8 {
            return Ok(None);
        }
        let size = self.number(4)?;
        let kind = [0, 1, 2, 3].map(|at| self.0[at]);
        self.take(4)?;
        let body = match size {
            0 => self.0.len() as u64,
            1 => self.number(8)?.saturating_sub(16),
            size => size.saturating_sub(8),
        };
        let body = usize::try_from(body).map_err(|_| damaged("The recording is damaged."))?;
        Ok(Some((kind, Self(self.take(body)?))))
    }

    fn find(&self, path: &[&[u8; 4]]) -> io::Result<Self> {
        let Some((first, rest)) = path.split_first() else {
            return Ok(Self(self.0));
        };
        let mut inside = Self(self.0);
        while let Some((kind, body)) = inside.boxed()? {
            if kind == **first {
                return body.find(rest);
            }
        }
        Err(wrong("The recording has no video Ruru can join."))
    }
}

struct Defaults {
    lasts: u32,
    size: u32,
    flags: u32,
}

fn parameter_sets(entry: &[u8]) -> io::Result<Vec<u8>> {
    let mut fields = Bytes(entry);
    fields.take(8 + VISUAL)?;
    let mut config = fields.find(&[b"avcC"])?;
    config.take(4)?;
    if config.number(1)? & 3 != 3 {
        return Err(wrong("The recording has video Ruru cannot join."));
    }
    let mut sets = Vec::new();
    for bits in [31, 255] {
        for _ in 0..config.number(1)? & bits {
            let size = config.number(2)?;
            sets.extend((size as u32).to_be_bytes());
            sets.extend(config.take(size as usize)?);
        }
    }
    Ok(sets)
}

struct Reader {
    entry: Vec<u8>,
    sets: Vec<u8>,
    scale: u64,
    track: u32,
    defaults: Defaults,
}

impl Reader {
    fn open(movie: &Bytes) -> io::Result<Self> {
        let mut boxes = Bytes(movie.0);
        while let Some((kind, track)) = boxes.boxed()? {
            if &kind != b"trak" {
                continue;
            }
            let mut handler = track.find(&[b"mdia", b"hdlr"])?;
            handler.take(8)?;
            if handler.take(4)? != b"vide" {
                continue;
            }
            let mut head = track.find(&[b"tkhd"])?;
            let long = head.number(1)? == 1;
            head.take(if long { 19 } else { 11 })?;
            let id = head.u32()?;
            let mut media = track.find(&[b"mdia", b"mdhd"])?;
            let long = media.number(1)? == 1;
            media.take(if long { 19 } else { 11 })?;
            let scale = u64::from(media.u32()?);
            let mut entries = track.find(&[b"mdia", b"minf", b"stbl", b"stsd"])?;
            entries.take(8)?;
            let size = Bytes(entries.0).number(4)? as usize;
            let entry = entries.take(size)?.to_vec();
            if entry.get(4..8) != Some(b"avc1") || scale == 0 {
                return Err(wrong("Ruru can only join H.264 recordings."));
            }
            let mut extends = movie.find(&[b"mvex"])?;
            while let Some((_, mut body)) = extends.boxed()? {
                if body.0.len() != 24 {
                    continue;
                }
                body.take(4)?;
                if body.u32()? != id {
                    continue;
                }
                body.take(4)?;
                return Ok(Self {
                    sets: parameter_sets(&entry)?,
                    entry,
                    scale,
                    track: id,
                    defaults: Defaults {
                        lasts: body.u32()?,
                        size: body.u32()?,
                        flags: body.u32()?,
                    },
                });
            }
        }
        Err(wrong("The recording has no video Ruru can join."))
    }

    fn fragment(&self, whole: &Bytes, at: u64, read: &mut Found) -> io::Result<()> {
        let mut parts = Bytes(whole.0);
        while let Some((kind, traf)) = parts.boxed()? {
            if &kind != b"traf" {
                continue;
            }
            let mut head = traf.find(&[b"tfhd"])?;
            let flags = head.u32()?;
            if head.u32()? != self.track {
                continue;
            }
            let base = if flags & 1 == 0 { at } else { head.number(8)? };
            head.take(if flags & 2 == 0 { 0 } else { 4 })?;
            let mut given = |flag, or| {
                if flags & flag == 0 {
                    Ok(or)
                } else {
                    head.u32()
                }
            };
            let lasts = given(8, self.defaults.lasts)?;
            let size = given(16, self.defaults.size)?;
            let marks = given(32, self.defaults.flags)?;
            if let Ok(mut time) = traf.find(&[b"tfdt"]) {
                let long = time.number(1)? == 1;
                time.take(3)?;
                read.reach(time.number(if long { 8 } else { 4 })?);
            }
            let mut next = base;
            let mut runs = Bytes(traf.0);
            while let Some((kind, mut run)) = runs.boxed()? {
                if &kind != b"trun" {
                    continue;
                }
                let flags = run.u32()?;
                let count = run.u32()?;
                if flags & 1 != 0 {
                    next = base.saturating_add_signed(i64::from(run.u32()? as i32));
                }
                let first = if flags & 4 == 0 { marks } else { run.u32()? };
                for turn in 0..count {
                    let mut given = |flag, or| if flags & flag == 0 { Ok(or) } else { run.u32() };
                    let lasts = given(0x100, lasts)?;
                    let size = given(0x200, size)?;
                    let marks = given(0x400, if turn == 0 { first } else { marks })?;
                    let shift = given(0x800, 0)? as i32;
                    read.add(next, size, lasts, shift, marks & 0x1_0000 == 0)?;
                    next += u64::from(size);
                }
            }
        }
        Ok(())
    }
}

struct Found {
    length: u64,
    clock: u64,
    frames: Vec<(u64, u32, u64, i32, bool)>,
}

impl Found {
    fn reach(&mut self, time: u64) {
        if let Some(last) = self.frames.last_mut()
            && time > self.clock
        {
            last.2 += time - self.clock;
        }
        self.clock = self.clock.max(time);
    }

    fn add(&mut self, place: u64, size: u32, lasts: u32, shift: i32, key: bool) -> io::Result<()> {
        if self.frames.len() >= FRAMES {
            return Err(wrong("The recording is too long to join."));
        }
        self.clock += u64::from(lasts);
        if (key || !self.frames.is_empty()) && place + u64::from(size) <= self.length {
            self.frames
                .push((place, size, u64::from(lasts), shift, key));
        }
        Ok(())
    }
}

fn next_box(file: &mut fs::File, at: u64, end: u64) -> io::Result<Option<([u8; 4], u64, u64)>> {
    if at + 8 > end {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(at))?;
    let mut head = [0; 16];
    file.read_exact(&mut head[..8])?;
    let kind = [head[4], head[5], head[6], head[7]];
    let size = Bytes(&head[..4]).number(4)?;
    let (skip, size) = match size {
        0 => (8, end - at),
        1 => {
            file.read_exact(&mut head[8..])?;
            (16, Bytes(&head[8..]).number(8)?)
        }
        size => (8, size),
    };
    if size < skip {
        return Err(damaged("The recording is damaged."));
    }
    Ok(Some((kind, at + skip, size - skip)))
}

impl Film {
    pub fn read(file: Source) -> io::Result<Self> {
        let mut open = fs::File::open((*file).as_ref())?;
        let length = open.metadata()?.len();
        let mut reader = None;
        let mut read = Found {
            length,
            clock: 0,
            frames: Vec::new(),
        };
        let mut at = 0;
        while let Some((kind, body, size)) = next_box(&mut open, at, length)? {
            if matches!(&kind, b"moov" | b"moof") {
                if size > HEAD || body + size > length {
                    break;
                }
                let mut bytes = vec![0; size as usize];
                open.read_exact(&mut bytes)?;
                match (&kind, &reader) {
                    (b"moov", _) => reader = Some(Reader::open(&Bytes(&bytes))?),
                    (_, Some(reader)) => reader.fragment(&Bytes(&bytes), at, &mut read)?,
                    (_, None) => return Err(damaged("The recording is damaged.")),
                }
            }
            at = body.saturating_add(size);
        }
        let reader = reader.ok_or_else(|| damaged("The recording is damaged."))?;
        let first = read.frames.first().map_or(0, |frame| frame.3);
        let mut pauses = Vec::new();
        let mut frames = Vec::with_capacity(read.frames.len());
        for (place, size, lasts, shift, key) in read.frames {
            let mut lasts = lasts * u64::from(SCALE) / reader.scale;
            if lasts > PAUSE {
                pauses.push((frames.len() + 1, lasts - u64::from(FRAME)));
                lasts = FRAME.into();
            }
            let shift = i64::from(shift) - i64::from(first);
            let shift = shift * i64::from(SCALE) / reader.scale.cast_signed();
            frames.push(Frame {
                place,
                size,
                lasts: lasts as u32,
                shift: shift as i32,
                key,
            });
        }
        if frames.is_empty() {
            return Err(damaged("The recording is empty."));
        }
        Ok(Self {
            file,
            entry: reader.entry,
            sets: reader.sets,
            frames,
            pauses,
        })
    }

    pub fn plays(&self) -> u64 {
        self.frames.iter().map(|f| u64::from(f.lasts)).sum()
    }

    pub fn lasts(&self) -> u64 {
        self.plays() + self.pauses.iter().map(|(_, lost)| lost).sum::<u64>()
    }

    pub fn size(&self) -> u64 {
        self.frames.iter().map(|f| u64::from(f.size)).sum()
    }

    pub fn parts(&self) -> Vec<Part> {
        let mut parts = Vec::new();
        let (mut first, mut starts, mut plays) = (0, 0, 0);
        let ends = self.pauses.iter().copied();
        for (end, lost) in ends.chain([(self.frames.len(), 0)]) {
            let frames = &self.frames[first..end];
            let length = frames.iter().map(|f| u64::from(f.lasts)).sum();
            if length > 0 {
                parts.push(Part {
                    starts,
                    plays,
                    length,
                });
            }
            plays += length;
            starts += length + lost;
            first = end;
        }
        parts
    }

    fn sized(&self) -> impl Iterator<Item = u64> {
        self.frames
            .iter()
            .map(|f| u64::from(f.size) + if f.key { self.sets.len() as u64 } else { 0 })
    }
}

fn boxed(kind: &[u8; 4], parts: &[&[u8]]) -> Vec<u8> {
    let size: usize = parts.iter().map(|part| part.len()).sum();
    let mut out = Vec::with_capacity(size + 8);
    out.extend((size as u32 + 8).to_be_bytes());
    out.extend(kind);
    for part in parts {
        out.extend(*part);
    }
    out
}

fn numbers(all: impl IntoIterator<Item = u32>) -> Vec<u8> {
    all.into_iter().flat_map(u32::to_be_bytes).collect()
}

fn table(kind: &[u8; 4], version: u32, rows: &[impl AsRef<[u32]>]) -> Vec<u8> {
    let head = [version << 24, rows.len() as u32];
    let all = rows.iter().flat_map(|row| row.as_ref().iter().copied());
    boxed(kind, &[&numbers(head.into_iter().chain(all))])
}

fn grouped<const N: usize>(all: impl Iterator<Item = [u32; N]>) -> Vec<Vec<u32>> {
    let mut rows: Vec<Vec<u32>> = Vec::new();
    for one in all {
        match rows.last_mut() {
            Some(row) if row[1..] == one => row[0] += 1,
            _ => rows.push([&[1], &one[..]].concat()),
        }
    }
    rows
}

fn size_of(entry: &[u8]) -> (u32, u32) {
    let side = |at: usize| {
        entry
            .get(at..at + 2)
            .map_or(0, |two| u32::from(u16::from_be_bytes([two[0], two[1]])))
    };
    (side(32), side(34))
}

fn movie(films: &[Film], places: &[u32]) -> Vec<u8> {
    let mut entries: Vec<&[u8]> = Vec::new();
    let mut chunks: Vec<[u32; 3]> = Vec::new();
    let mut chunk = 1;
    for film in films {
        let known = entries.iter().position(|entry| *entry == film.entry);
        let entry = known.unwrap_or_else(|| {
            entries.push(&film.entry);
            entries.len() - 1
        });
        let entry = entry as u32 + 1;
        if chunks.last().is_none_or(|last| last[2] != entry) {
            chunks.push([chunk, 1, entry]);
        }
        chunk += film.frames.len() as u32;
    }
    let frames = || films.iter().flat_map(|film| &film.frames);
    let length: u32 = frames().map(|frame| frame.lasts).sum();
    let sides = entries.iter().map(|entry| size_of(entry));
    let (wide, high) = sides.fold((0, 0), |a, b| (a.0.max(b.0), a.1.max(b.1)));
    let keys: Vec<[u32; 1]> = frames()
        .zip(1..)
        .filter_map(|(frame, number)| frame.key.then_some([number]))
        .collect();
    let sizes = films.iter().flat_map(Film::sized).map(|size| size as u32);
    let places: Vec<[u32; 1]> = places.iter().map(|place| [*place]).collect();
    let described = [&numbers([0, entries.len() as u32])[..], &entries.concat()].concat();
    let mut tables = vec![
        boxed(b"stsd", &[&described]),
        table(b"stts", 0, &grouped(frames().map(|f| [f.lasts]))),
    ];
    if frames().any(|frame| frame.shift != 0) {
        let shifts = grouped(frames().map(|f| [f.shift.cast_unsigned()]));
        tables.push(table(b"ctts", 1, &shifts));
    }
    let count = [0, 0, places.len() as u32];
    tables.extend([
        table(b"stss", 0, &keys),
        table(b"stsc", 0, &chunks),
        boxed(b"stsz", &[&numbers(count.into_iter().chain(sizes))]),
        table(b"stco", 0, &places),
    ]);
    let here = table(b"dref", 0, &[[12, u32::from_be_bytes(*b"url "), 1]]);
    let video = boxed(
        b"minf",
        &[
            &boxed(b"vmhd", &[&numbers([1, 0, 0])]),
            &boxed(b"dinf", &[&here]),
            &boxed(b"stbl", &[&tables.concat()]),
        ],
    );
    let media = boxed(
        b"mdia",
        &[
            &boxed(b"mdhd", &[&numbers([0, 0, 0, SCALE, length, 0x55c4_0000])]),
            &boxed(b"hdlr", &[&[0; 8], b"vide", &[0; 13]]),
            &video,
        ],
    );
    let place = [3, 0, 0, 1, 0, length, 0, 0, 0, 0];
    let shown = place
        .into_iter()
        .chain(MATRIX)
        .chain([wide << 16, high << 16]);
    let track = boxed(b"trak", &[&boxed(b"tkhd", &[&numbers(shown)]), &media]);
    let head = [0, 0, 0, SCALE, length, 0x1_0000, 0x100_0000, 0, 0];
    let head = head.into_iter().chain(MATRIX).chain([0; 6]).chain([2]);
    boxed(b"moov", &[&boxed(b"mvhd", &[&numbers(head)]), &track])
}

pub fn join(films: &[Film], to: fs::File, path: &Path) -> io::Result<Vec<Film>> {
    let too_large = || wrong("The footage is too large.");
    let sizes: Vec<u64> = films.iter().flat_map(Film::sized).collect();
    let kind = boxed(b"ftyp", &[b"isom", &numbers([512]), b"isomiso2avc1mp41"]);
    let head = movie(films, &vec![0; sizes.len()]).len();
    let mut next = (kind.len() + head + 8) as u64;
    let mut places = Vec::with_capacity(sizes.len());
    for size in &sizes {
        places.push(u32::try_from(next).map_err(|_| too_large())?);
        next += size;
    }
    let all = u32::try_from(sizes.iter().sum::<u64>() + 8).map_err(|_| too_large())?;
    let mut out = BufWriter::with_capacity(256 * 1024, to);
    out.write_all(&kind)?;
    out.write_all(&movie(films, &places))?;
    out.write_all(&all.to_be_bytes())?;
    out.write_all(b"mdat")?;
    let whole: Source = Arc::new(path.to_path_buf());
    let mut placed = places.into_iter().zip(sizes);
    let mut joined = Vec::with_capacity(films.len());
    for film in films {
        let mut from = BufReader::with_capacity(256 * 1024, fs::File::open((*film.file).as_ref())?);
        let mut at = 0_u64;
        let mut frames = Vec::with_capacity(film.frames.len());
        for frame in &film.frames {
            if frame.key {
                out.write_all(&film.sets)?;
            }
            from.seek_relative(frame.place.cast_signed() - at.cast_signed())?;
            at = frame.place + u64::from(frame.size);
            let copied = io::copy(&mut from.by_ref().take(frame.size.into()), &mut out)?;
            if copied != u64::from(frame.size) {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            if let Some((place, size)) = placed.next() {
                frames.push(Frame {
                    place: place.into(),
                    size: size as u32,
                    ..*frame
                });
            }
        }
        joined.push(Film {
            file: whole.clone(),
            entry: film.entry.clone(),
            sets: Vec::new(),
            frames,
            pauses: film.pauses.clone(),
        });
    }
    out.into_inner()?.sync_all()?;
    Ok(joined)
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::security::store::TestDir;

    pub struct Shoot {
        pub sets: &'static [u8],
        pub wide: u16,
        pub seconds: u32,
        pub pause: u32,
    }

    pub fn shoot(shoot: &Shoot) -> Vec<u8> {
        shoot_times(shoot, u64::from)
    }

    pub fn shoot_times(shoot: &Shoot, shows: impl Fn(u32) -> u64) -> Vec<u8> {
        let Shoot { sets, wide, .. } = shoot;
        let long = |bytes: &[u8]| [&(bytes.len() as u16).to_be_bytes()[..], bytes].concat();
        let config = [
            &[1, 77, 0, 41, 255, 225][..],
            &long(sets),
            &[1],
            &long(b"pps"),
        ]
        .concat();
        let mut visual = vec![0; VISUAL];
        visual[7] = 1;
        visual[24..26].copy_from_slice(&wide.to_be_bytes());
        visual[26..28].copy_from_slice(&90_u16.to_be_bytes());
        let entry = boxed(b"avc1", &[&visual, &boxed(b"avcC", &[&config])]);
        let described = [&numbers([0, 1])[..], &entry].concat();
        let inside = boxed(b"stbl", &[&boxed(b"stsd", &[&described])]);
        let media = [
            boxed(b"mdhd", &[&numbers([0, 0, 0, 1000, 0, 0])]),
            boxed(b"hdlr", &[&[0; 8], b"vide", &[0; 13]]),
            boxed(b"minf", &[&inside]),
        ];
        let track = [
            boxed(b"tkhd", &[&numbers([0, 0, 0, 1, 0])]),
            boxed(b"mdia", &[&media.concat()]),
        ];
        let extends = boxed(b"trex", &[&numbers([0, 1, 1, 100, 0, 0x1_0000])]);
        let moov = [
            boxed(b"trak", &[&track.concat()]),
            boxed(b"mvex", &[&extends]),
        ];
        let mut out = [
            boxed(b"ftyp", &[b"isom"]),
            boxed(b"moov", &[&moov.concat()]),
        ]
        .concat();
        for second in 0..shoot.seconds {
            let frames: Vec<Vec<u8>> = (0..10)
                .map(|frame| format!("{wide}:{}.{frame};", shows(second)).into_bytes())
                .collect();
            let time = second * 1000 + if second > 0 { shoot.pause } else { 0 };
            let sizes = frames.iter().map(|frame| frame.len() as u32);
            let run = [0x205, 10, 0, 0x200_0000].into_iter().chain(sizes);
            let fragment = |place: u32| {
                let run: Vec<u32> = run.clone().collect();
                let run = [&run[..2], &[place], &run[3..]].concat();
                let parts = [
                    boxed(b"tfhd", &[&numbers([0x2_0000, 1])]),
                    boxed(b"tfdt", &[&numbers([0, time])]),
                    boxed(b"trun", &[&numbers(run)]),
                ];
                boxed(b"moof", &[&boxed(b"traf", &[&parts.concat()])])
            };
            let size = fragment(0).len() as u32;
            out.extend(fragment(size + 8));
            out.extend(boxed(b"mdat", &[&frames.concat()]));
        }
        out
    }

    pub fn saved(dir: &TestDir, name: &str, bytes: &[u8]) -> Source {
        let path = dir.0.join(name);
        fs::write(&path, bytes).unwrap();
        Arc::new(path)
    }

    fn numbers_in(movie: &[u8], kind: &[u8; 4]) -> Vec<u32> {
        let found = Bytes(movie)
            .find(&[b"moov", b"trak", b"mdia", b"minf", b"stbl", kind])
            .unwrap();
        found
            .0
            .chunks(4)
            .map(|four| u32::from_be_bytes(four.try_into().unwrap()))
            .collect()
    }

    const GATE: Shoot = Shoot {
        sets: b"gate",
        wide: 160,
        seconds: 2,
        pause: 0,
    };
    const YARD: Shoot = Shoot {
        sets: b"the yard",
        wide: 320,
        seconds: 1,
        pause: 0,
    };

    #[test]
    fn films_of_different_cameras_become_one_file_with_each_frame_in_its_place() {
        let dir = TestDir::new();
        let film = |name, shot: &Shoot| Film::read(saved(&dir, name, &shoot(shot))).unwrap();
        let (gate, yard) = (film("gate", &GATE), film("yard", &YARD));
        assert_eq!(gate.lasts(), 2 * u64::from(SCALE));
        let path = dir.0.join("joined");
        let to = fs::File::create(&path).unwrap();
        let joined = join(&[gate.clone(), yard, gate], to, &path).unwrap();
        let movie = fs::read(&path).unwrap();
        assert_eq!(numbers_in(&movie, b"stsd")[1], 2, "one entry a camera");
        assert_eq!(
            numbers_in(&movie, b"stsc"),
            [0, 3, 1, 1, 1, 21, 1, 2, 31, 1, 1]
        );
        assert_eq!(numbers_in(&movie, b"stts"), [0, 1, 50, 9000]);
        assert_eq!(numbers_in(&movie, b"stss"), [0, 5, 1, 11, 21, 31, 41]);
        let (sizes, places) = (numbers_in(&movie, b"stsz"), numbers_in(&movie, b"stco"));
        let frame = |at: usize| {
            let place = places[at + 2] as usize;
            &movie[place..place + sizes[at + 3] as usize]
        };
        let sets = |name: &[u8]| {
            let long = |set: &[u8]| [&(set.len() as u32).to_be_bytes()[..], set].concat();
            [long(name), long(b"pps")].concat()
        };
        assert_eq!(frame(0), [&sets(b"gate")[..], b"160:0.0;"].concat());
        assert_eq!(frame(1), b"160:0.1;");
        assert_eq!(frame(20), [&sets(b"the yard")[..], b"320:0.0;"].concat());
        assert_eq!(frame(49), b"160:1.9;");

        let (again, longer) = (dir.0.join("again"), film("more", &YARD));
        let films = [joined, vec![longer]].concat();
        let to = fs::File::create(&again).unwrap();
        join(&films, to, &again).unwrap();
        let grown = fs::read(&again).unwrap();
        let (longer_sizes, places) = (numbers_in(&grown, b"stsz"), numbers_in(&grown, b"stco"));
        assert_eq!(longer_sizes[3..53], sizes[3..], "nothing is put in twice");
        let place = places[2] as usize;
        assert_eq!(&grown[place..place + sizes[3] as usize], frame(0));
    }

    #[test]
    fn a_pause_in_the_recording_is_cut_out_but_keeps_the_clock_right() {
        let dir = TestDir::new();
        let paused = Shoot {
            pause: 7000,
            ..GATE
        };
        let film = Film::read(saved(&dir, "a", &shoot(&paused))).unwrap();
        let second = u64::from(SCALE);
        assert_eq!(film.lasts(), 9 * second);
        assert_eq!(film.plays(), second * 9 / 10 + u64::from(FRAME) + second);
        let parts = film.parts();
        assert_eq!((parts[0].starts, parts[0].plays), (0, 0));
        assert_eq!(parts[1].starts, 8 * second);
        assert_eq!(parts[1].plays, parts[0].length);
        assert_eq!(parts[1].length, second);
    }

    #[test]
    fn what_cannot_be_joined_is_refused_and_a_cut_off_recording_keeps_its_start() {
        let dir = TestDir::new();
        let whole = shoot(&GATE);
        for (name, bytes) in [
            ("empty", Vec::new()),
            ("words", b"{\"success\": false}".to_vec()),
            ("head", whole[..300].to_vec()),
        ] {
            assert!(Film::read(saved(&dir, name, &bytes)).is_err(), "{name}");
        }
        let place = whole.windows(4).position(|four| four == b"avc1").unwrap();
        let mut hevc = whole.clone();
        hevc[place..place + 4].copy_from_slice(b"hvc1");
        let refused = Film::read(saved(&dir, "hevc", &hevc)).err().unwrap();
        assert!(refused.to_string().contains("H.264"));
        let cut = Film::read(saved(&dir, "cut", &whole[..whole.len() - 4])).unwrap();
        assert_eq!(cut.plays(), u64::from(SCALE) * 19 / 10);
        for end in 0..whole.len() {
            let _ = Film::read(saved(&dir, "any", &whole[..end]));
        }
    }
}
