from optkit import load, main

if __name__ == "__main__":
    main([load(n) for n in ['part_decomposer']], 'min', check="feasibility_check.py")
