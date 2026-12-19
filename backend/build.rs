fn main() {
    println!("cargo:rerun-if-changed=proto/fyers_tbt.proto");
    let mut config = prost_build::Config::new();
    config.protoc_executable(
        protoc_bin_vendored::protoc_bin_path().expect("vendored protoc is available"),
    );
    let protobuf_include =
        protoc_bin_vendored::include_path().expect("vendored protobuf includes are available");
    config
        .compile_protos(
            &["proto/fyers_tbt.proto"],
            &[
                "proto",
                protobuf_include
                    .to_str()
                    .expect("protobuf include path is UTF-8"),
            ],
        )
        .expect("FYERS TBT protobuf schema must compile");
}
