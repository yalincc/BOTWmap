package main

import (
	"math"
	"testing"
)

func TestValidTriple(t *testing.T) {
	cases := []struct {
		name      string
		x, alt, z float32
		want      bool
	}{
		{"overworld", 900.1, 131.34, 157.02, true},
		{"shrine small", -75.50, 15.70, 75.50, true},
		{"shrine center alt", 0, 15.0, 0, true},
		{"shrine z only", 0, 0, 12.5, true},
		{"all zero", 0, 0, 0, false},
		{"nan x", float32(math.NaN()), 100, 200, false},
		{"out of x low", -7001, 100, 0, false},
		{"out of alt high", 0, 5000, 0, false},
		{"denormal pointer bytes", 1e-30, 100, 200, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := validTriple(tc.x, tc.alt, tc.z); got != tc.want {
				t.Fatalf("validTriple(%v, %v, %v) = %v, want %v", tc.x, tc.alt, tc.z, got, tc.want)
			}
		})
	}
}
