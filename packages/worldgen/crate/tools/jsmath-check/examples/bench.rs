use jsmath::math;
use std::hint::black_box;
use std::time::Instant;

fn main() {
    let n = 1 << 16;
    let mut s: u64 = 0x9e3779b97f4a7c15;
    let mut rnd = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        (s >> 11) as f64 / (1u64 << 53) as f64
    };
    let mk = |f: &mut dyn FnMut() -> f64| (0..n).map(|_| f()).collect::<Vec<f64>>();
    let sym = mk(&mut || (rnd() - 0.5) * 20.0);
    let sym2 = mk(&mut || (rnd() - 0.5) * 200.0);
    let pos = mk(&mut || rnd() * 10.0);
    let big = mk(&mut || (rnd() - 0.5) * 2000.0);
    let reps = 10;
    let run = |name: &str, xs: &[f64], f: &dyn Fn(f64, f64) -> f64| {
        let mut acc = 0.0;
        let mut best = f64::INFINITY;
        // min over many short trials: the machine is shared, so take the least-disturbed one
        for _ in 0..60 {
            let t = Instant::now();
            for _ in 0..reps {
                for w in xs.windows(2) {
                    acc += f(black_box(w[0]), black_box(w[1]));
                }
            }
            let ns = t.elapsed().as_nanos() as f64 / ((xs.len() - 1) * reps) as f64;
            best = best.min(ns);
        }
        black_box(acc);
        println!("native {name}: {best:.2} ns/call");
    };
    run("sin", &sym, &|x, _| math::sin(x));
    run("cos", &sym, &|x, _| math::cos(x));
    run("atan2", &sym2, &|y, x| math::atan2(y, x));
    run("pow", &pos, &|x, y| math::pow(x, y));
    run("exp", &sym, &|x, _| math::exp(x));
    run("hypot2", &big, &|a, b| math::hypot2(a, b));
    run("(loop overhead)", &sym, &|x, _| x);
}
