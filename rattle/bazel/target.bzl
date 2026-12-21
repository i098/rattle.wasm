# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

"""The target that a build compiles every crate for, as in `--//bazel:target=wasm64-wasi`."""

load("@bazel_skylib//rules:common_settings.bzl", "BuildSettingInfo")

DEFAULT = "x86_64-linux"
WASM64 = "wasm64-wasi"

_WASM64 = Label("//bazel:wasm64_wasi")

def on_wasm64(wasm64, otherwise):
    """WASM64 when the build compiles for wasm64-wasi, else OTHERWISE."""
    return select({_WASM64: wasm64, "//conditions:default": otherwise})

# A wasm64 program runs under wasmtime, so it can't use what a Linux process has: the interpreter, a signal or a
# Linux system call that WASI lacks. A target with this compatibility is skipped on wasm64.
NATIVE_ONLY = on_wasm64([Label("@platforms//:incompatible")], [])

# A crate claims only the targets its root names, and a harness may claim no target that its crate lacks. So only a
# wasm64 build reads the root that names wasm64-wasi, and a crate that claims x86-64 alone still has tests.
def _harness_roots(stem):
    return Label("//bazel/harness:%s.rt" % stem), Label("//bazel/harness:%s_wasm64.rt" % stem)

def harness_root(stem):
    """The root of a test harness, `plain` or `with_io`, for the build's target, and its sources."""
    native, wasm64 = _harness_roots(stem)
    return on_wasm64(wasm64, native), on_wasm64([wasm64], [native])

def is_harness_root(label, stem):
    """Whether LABEL is the root of the harness STEM for some target."""
    return label in _harness_roots(stem)

TARGET_ATTRIBUTES = {
    "_target": attr.label(default = "//bazel:target"),
}

_SETTING = str(Label("//bazel:target"))

def _for_the_compiler_impl(_settings, _attr):
    return {_SETTING: DEFAULT}

# A tool that builds a wasm64 program runs on the machine that builds it.
for_the_compiler = transition(implementation = _for_the_compiler_impl, inputs = [], outputs = [_SETTING])

def target_words(ctx):
    """Nothing for the default, so that its steps' command lines stay as they were."""
    setting = getattr(ctx.attr, "_target", None)
    name = setting[BuildSettingInfo].value if setting else DEFAULT
    return [] if name == DEFAULT else ["--target", name]
