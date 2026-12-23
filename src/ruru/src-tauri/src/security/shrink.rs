use std::io::Cursor;

use image::{ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder, imageops};

const QUALITY: u8 = 80;
const LARGEST: u32 = 8192;

pub fn to_height(jpeg: Vec<u8>, height: u32) -> Vec<u8> {
    smaller(&jpeg, height).unwrap_or(jpeg)
}

fn smaller(jpeg: &[u8], height: u32) -> Option<Vec<u8>> {
    let mut limits = Limits::default();
    limits.max_image_width = Some(LARGEST);
    limits.max_image_height = Some(LARGEST);
    let mut reader = ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg);
    reader.limits(limits);
    let picture = reader.decode().ok()?.into_rgb8();
    if picture.height() <= height {
        return None;
    }
    let width = u64::from(picture.width()) * u64::from(height) / u64::from(picture.height());
    let width = u32::try_from(width).ok()?.max(1);
    let small = imageops::thumbnail(&picture, width, height);
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, QUALITY)
        .encode_image(&small)
        .ok()?;
    (out.len() < jpeg.len()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: &[u8] = include_bytes!("../../security-agent/test-picture.jpg");

    fn size(jpeg: &[u8]) -> (u32, u32) {
        let picture = image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg).unwrap();
        (picture.width(), picture.height())
    }

    #[test]
    fn a_picture_shrinks_to_the_height_and_keeps_its_shape() {
        let (width, height) = size(PICTURE);
        let small = to_height(PICTURE.to_vec(), height / 2);
        assert_eq!(size(&small), (width * (height / 2) / height, height / 2));
        assert!(small.len() < PICTURE.len());
    }

    #[test]
    fn a_small_or_broken_picture_goes_as_it_is() {
        let (_, height) = size(PICTURE);
        assert_eq!(to_height(PICTURE.to_vec(), height), PICTURE);
        assert_eq!(to_height(vec![0xff, 0xd8, 0xff], 360), [0xff, 0xd8, 0xff]);
    }
}
