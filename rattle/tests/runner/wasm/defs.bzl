# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

load("@rules_shell//shell:sh_test.bzl", "sh_test")
load("//bazel:rules.bzl", "CrateInfo")

def _wasm_bodies_impl(ctx):
    crate = ctx.attr.crate[CrateInfo]
    files = crate.bodies.to_list()
    own = [file for file in files if file.owner == ctx.attr.crate.label]
    if not ctx.attr.below:
        return [DefaultInfo(files = depset(own))]

    # The crate's own file comes first, since the program takes the first file's limits.
    below = [file for file in files if file.owner != ctx.attr.crate.label]
    return [DefaultInfo(files = depset(own + below, order = "preorder"))]

wasm_bodies = rule(
    implementation = _wasm_bodies_impl,
    attrs = {
        "crate": attr.label(mandatory = True, providers = [CrateInfo]),
        "below": attr.bool(doc = "Also give the bodies files of the crates below it, after its own."),
    },
)

def wasm_program_test(name, crate = None, below = True, script = "run_source.sh", expected = None):
    """Builds the crate `name` at baseline, dev and O3, and runs each module in wasmtime.

    Makes `<name>_bodies` and the test `wasm_<name>_test`.

    Args:
      name: The program's folder under tests/runner/wasm.
      crate: The crate's label, if not `//tests/runner/wasm/<name>:<name>_wasm`.
      below: Also give the bodies files of the crates below it.
      script: The script that runs the modules and judges how they end.
      expected: The trap or standard error the script checks for, if it takes one.
    """
    crate = crate or "//tests/runner/wasm/{0}:{0}_wasm".format(name)
    bodies = name + "_bodies"
    wasm_bodies(name = bodies, below = below, crate = crate)
    sh_test(
        name = "wasm_{}_test".format(name),
        size = "small",
        srcs = [script],
        args = [
            "$(rootpath wasm_fixtures)",
            "$(rootpath @wasmtime//:wasmtime)",
            Label(crate).name,
            "baseline,dev,O3",
        ] + (["'{}'".format(expected)] if expected else []) + [
            "$(rootpaths :{})".format(bodies),
        ],
        data = [
            ":" + bodies,
            ":wasm_fixtures",
            "@wasmtime//:wasmtime",
        ],
        tags = ["runs_program"],
    )
