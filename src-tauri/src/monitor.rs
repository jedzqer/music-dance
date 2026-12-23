use std::sync::Mutex;

use cpal::{
    FromSample, I24, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};
use tauri::{
    State,
    ipc::{Channel, InvokeResponseBody},
};

#[derive(Default)]
pub struct Capture(Mutex<Option<cpal::Stream>>);

#[tauri::command]
pub async fn start_monitor(
    capture: State<'_, Capture>,
    samples: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let mut current = capture.0.lock().map_err(|err| err.to_string())?;
    *current = None;
    let device = cpal::default_host()
        .default_output_device()
        .ok_or("没有找到系统音频输出设备")?;
    let config = device
        .default_output_config()
        .map_err(|err| err.to_string())?;
    let stream_config = config.config();
    let sample_rate = stream_config.sample_rate;
    let channels = usize::from(stream_config.channels);
    let chunk_size = (sample_rate / 50) as usize * size_of::<f32>();
    let mut chunk = Vec::with_capacity(chunk_size);
    let errors = samples.clone();
    let stream = device
        .build_input_stream_raw(
            stream_config,
            config.sample_format(),
            move |data, _| {
                let mut push = |sample: f32| {
                    chunk.extend_from_slice(&sample.to_le_bytes());
                    if chunk.len() >= chunk_size {
                        let bytes = std::mem::replace(&mut chunk, Vec::with_capacity(chunk_size));
                        let _ = samples.send(InvokeResponseBody::Raw(bytes));
                    }
                };
                match data.sample_format() {
                    SampleFormat::F32 => downmix(data.as_slice::<f32>(), channels, &mut push),
                    SampleFormat::I32 => downmix(data.as_slice::<i32>(), channels, &mut push),
                    SampleFormat::I24 => downmix(data.as_slice::<I24>(), channels, &mut push),
                    SampleFormat::I16 => downmix(data.as_slice::<i16>(), channels, &mut push),
                    SampleFormat::U8 => downmix(data.as_slice::<u8>(), channels, &mut push),
                    _ => {}
                }
            },
            move |err| {
                log::warn!("系统音频监听已停止：{err}");
                let _ = errors.send(InvokeResponseBody::Raw(Vec::new()));
            },
            None,
        )
        .map_err(|err| err.to_string())?;
    stream.play().map_err(|err| err.to_string())?;
    *current = Some(stream);
    Ok(sample_rate)
}

fn downmix<T>(data: Option<&[T]>, channels: usize, push: &mut impl FnMut(f32))
where
    T: SizedSample,
    f32: FromSample<T>,
{
    if let Some(data) = data {
        for frame in data.chunks_exact(channels) {
            let sum: f32 = frame.iter().copied().map(f32::from_sample_).sum();
            push(sum / channels as f32);
        }
    }
}

#[tauri::command]
pub async fn stop_monitor(capture: State<'_, Capture>) -> Result<(), String> {
    *capture.0.lock().map_err(|err| err.to_string())? = None;
    Ok(())
}
